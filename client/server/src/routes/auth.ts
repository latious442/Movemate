import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { config, isCloudinaryConfigured, isEmailJsConfigured } from "../config.js";
import { db } from "../db.js";
import { messages } from "../messages.js";
import { sendRegistrationCode } from "../email.js";
import {
  destroyGraduateDocument,
  destroyImage,
  getGraduateDocumentPreviewUrl,
  uploadGraduateDocument,
} from "../cloudinary.js";

export const authRouter = Router();

const BEARER = /^Bearer\s+(\S+)\s*$/i;
const ALLOWED_EMAIL_DOMAIN_SUFFIXES = [".edu", ".edu.mm"];
const ALLOWED_EMAIL_DOMAINS = [
  "bu.ac.th",
  "dome.tu.ac.th",
  "rsu.ac.th",
  "stu.ac.th",
  "stu.pim.ac.th",
  "kbu.ac.th",
];
const graduateDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes },
});

async function deleteAdminUserData(userId: string): Promise<boolean> {
  const removed = await db.deleteAdminUser(userId);
  if (!removed) return false;

  await Promise.all([
    messages.deleteForUser(userId),
    ...removed.items
      .map((item) => item.photoPublicId)
      .filter((publicId): publicId is string => Boolean(publicId))
      .map((publicId) => destroyImage(publicId)),
    ...removed.graduateDocuments.map((document) =>
      destroyGraduateDocument(document.publicId, document.mimeType),
    ),
  ]);
  return true;
}

async function deleteGraduateApplicationData(applicationId: string): Promise<boolean> {
  if (await deleteAdminUserData(applicationId)) return true;

  const documents = await db.deleteAdminGraduateApplication(applicationId);
  if (!documents) return false;
  await Promise.all(
    documents.map((document) =>
      destroyGraduateDocument(document.publicId, document.mimeType),
    ),
  );
  return true;
}

function isValidEmail(email: string): boolean {
  const [localPart, domain, ...extraParts] = email.split("@");
  return Boolean(
    localPart &&
      domain &&
      !localPart.startsWith(".") &&
      !localPart.endsWith(".") &&
      !localPart.includes("..") &&
      domain.includes(".") &&
      !domain.startsWith(".") &&
      !domain.endsWith(".") &&
      !domain.includes("..") &&
      domain
        .split(".")
        .every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) &&
      extraParts.length === 0 &&
      !/\s/.test(email),
  );
}

function isUniversityEmail(email: string): boolean {
  const [localPart, domain, ...extraParts] = email.split("@");
  if (!isValidEmail(email) || !localPart || !domain || extraParts.length > 0) return false;

  return (
    ALLOWED_EMAIL_DOMAINS.includes(domain) ||
    ALLOWED_EMAIL_DOMAIN_SUFFIXES.some((suffix) => domain.endsWith(suffix))
  );
}

function getGraduateDocumentMimeType(buffer: Buffer): string | undefined {
  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return undefined;
}

async function cleanGraduateDocument(publicId: string, mimeType: string): Promise<void> {
  await destroyGraduateDocument(publicId, mimeType).catch((error: unknown) => {
    console.error("[auth] Failed to remove unclaimed graduate document:", error);
  });
}

function sessionUser(req: { headers: { authorization?: string } }) {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = BEARER.exec(header);
  if (!match) return null;
  const token = match[1];
  if (!token) return null;
  return db.getUserBySessionToken(token);
}

function bearerToken(req: { headers: { authorization?: string } }): string | undefined {
  const match = req.headers.authorization ? BEARER.exec(req.headers.authorization) : null;
  return match?.[1];
}

function matchesAdminPassword(provided: string, expected: string): boolean {
  const providedHash = createHash("sha256").update(provided).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedHash, expectedHash);
}

authRouter.post("/admin/login", async (req, res, next) => {
  try {
    if (!config.adminPassword) {
      res.status(503).json({ error: "Admin login is not configured on the server." });
      return;
    }

    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!matchesAdminPassword(password, config.adminPassword)) {
      res.status(401).json({ error: "The admin password is incorrect." });
      return;
    }

    const session = await db.createAdminSession();
    res.json({ token: session.token });
  } catch (error) {
    next(error);
  }
});

authRouter.use("/admin", async (req, res, next) => {
  try {
    const token = bearerToken(req);
    if (!token || !(await db.hasAdminSession(token))) {
      res.status(401).json({ error: "Admin sign-in required." });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin/stats", async (req, res, next) => {
  try {
    const [databaseCounts, messageCounts] = await Promise.all([
      db.getAdminCounts(),
      messages.getAdminCounts(),
    ]);
    res.json({ ...databaseCounts, ...messageCounts });
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin/posts", async (_req, res, next) => {
  try {
    res.json(await db.listAdminPosts());
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin/users", async (_req, res, next) => {
  try {
    res.json(await db.listAdminUsers());
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin/graduates", async (_req, res, next) => {
  try {
    const registrations = await db.listAdminGraduateApplications();
    res.json(
      registrations.map((registration) => ({
        id: registration.id,
        name: registration.name,
        email: registration.email,
        documentFileName: registration.documentFileName,
        documentMimeType: registration.documentMimeType,
        status: registration.status,
        documentPreviewUrl: getGraduateDocumentPreviewUrl(
          registration.documentPublicId,
          registration.documentMimeType,
        ),
        createdAt: registration.createdAt,
      })),
    );
  } catch (error) {
    next(error);
  }
});

authRouter.patch("/admin/graduates/:id", async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (status !== "Approved" && status !== "Rejected") {
      res.status(400).json({ error: "Choose Approved or Rejected." });
      return;
    }

    if (status === "Rejected") {
      const deleted = await deleteGraduateApplicationData(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: "Graduate application not found." });
        return;
      }
      res.json({ id: req.params.id, status, deleted: true });
      return;
    }

    const result = await db.updateGraduateApplicationStatus(req.params.id, status);
    if (result === "not_found") {
      res.status(404).json({ error: "Graduate application not found." });
      return;
    }
    res.json({ id: req.params.id, status });
  } catch (error) {
    next(error);
  }
});

authRouter.delete("/admin/graduates/:id", async (req, res, next) => {
  try {
    const removed = await deleteGraduateApplicationData(req.params.id);
    if (!removed) {
      res.status(404).json({ error: "Graduate application not found." });
      return;
    }
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

authRouter.post("/admin/users", async (req, res, next) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password =
      typeof req.body?.password === "string" ? req.body.password.trim() : "";
    if (!name) {
      res.status(400).json({ error: "Enter the user's name." });
      return;
    }
    if (!isUniversityEmail(email)) {
      res.status(400).json({
        error: "Use a valid email address from an approved university domain.",
      });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ error: "Password must be at least 4 characters." });
      return;
    }

    const result = await db.createAdminUser(name, email, password);
    if ("error" in result) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    res.status(201).json(result.user);
  } catch (error) {
    next(error);
  }
});

authRouter.patch("/admin/users/:id", async (req, res, next) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const passwordWasProvided = Object.hasOwn(req.body ?? {}, "password");
    const password =
      typeof req.body?.password === "string" ? req.body.password.trim() : "";
    if (!name) {
      res.status(400).json({ error: "Enter the user's name." });
      return;
    }
    if (!isUniversityEmail(email)) {
      res.status(400).json({
        error: "Use a valid email address from an approved university domain.",
      });
      return;
    }
    if (passwordWasProvided && req.body.password !== "" && password.length < 4) {
      res.status(400).json({ error: "Password must be at least 4 characters." });
      return;
    }

    const result = await db.updateAdminUser(
      req.params.id,
      name,
      email,
      password || undefined,
    );
    if ("error" in result) {
      if (result.error === "duplicate") {
        res.status(409).json({ error: "An account with this email already exists." });
      } else {
        res.status(404).json({ error: "User not found." });
      }
      return;
    }
    res.json(result.user);
  } catch (error) {
    next(error);
  }
});

authRouter.delete("/admin/users/:id", async (req, res, next) => {
  try {
    const removed = await deleteAdminUserData(req.params.id);
    if (!removed) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin/chatmessages", async (_req, res, next) => {
  try {
    const [users, allMessages] = await Promise.all([
      db.listAdminUsers(),
      messages.listAllForAdmin(),
    ]);
    const usersById = new Map(users.map((user) => [user.id, user]));
    res.json(
      allMessages.map((message) => ({
        ...message,
        senderName: usersById.get(message.senderId)?.name ?? "Unknown user",
        senderEmail: usersById.get(message.senderId)?.email ?? null,
        receiverName: usersById.get(message.receiverId)?.name ?? "Unknown user",
        receiverEmail: usersById.get(message.receiverId)?.email ?? null,
      })),
    );
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin/chatmessages/conversation", async (req, res, next) => {
  try {
    const firstAccountId =
      typeof req.query.firstAccountId === "string" ? req.query.firstAccountId : "";
    const secondAccountId =
      typeof req.query.secondAccountId === "string" ? req.query.secondAccountId : "";
    if (!firstAccountId || !secondAccountId) {
      res.status(400).json({ error: "Select two accounts." });
      return;
    }
    if (firstAccountId === secondAccountId) {
      res.status(400).json({ error: "Select two different users." });
      return;
    }

    const [users, conversation] = await Promise.all([
      db.listAdminUsers(),
      messages.listConversationForAdmin(firstAccountId, secondAccountId),
    ]);
    const usersById = new Map(users.map((user) => [user.id, user]));
    res.json(
      conversation.map((message) => ({
        ...message,
        senderName: usersById.get(message.senderId)?.name ?? "Unknown user",
        senderEmail: usersById.get(message.senderId)?.email ?? null,
        receiverName: usersById.get(message.receiverId)?.name ?? "Unknown user",
        receiverEmail: usersById.get(message.receiverId)?.email ?? null,
      })),
    );
  } catch (error) {
    next(error);
  }
});

authRouter.delete("/admin/posts/:id", async (req, res, next) => {
  try {
    const removed = await db.deleteAdminItem(req.params.id);
    if (!removed) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    if (removed.photoPublicId) await destroyImage(removed.photoPublicId);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

authRouter.delete("/admin/chatmessages/:id", async (req, res, next) => {
  try {
    const deleted = await messages.deleteForAdmin(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: "Chat message not found." });
      return;
    }
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

authRouter.post("/admin/logout", async (req, res, next) => {
  try {
    const token = bearerToken(req);
    if (token) await db.deleteAdminSession(token);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

authRouter.get("/auth/me", async (req, res, next) => {
  try {
    const user = await sessionUser(req);
    if (!user) {
      res.status(401).json({ error: "Not signed in." });
      return;
    }
    res.json({ user: { id: user.id, name: user.name, email: user.email } });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/auth/register", async (req, res, next) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password.trim() : "";

    if (!name) {
      res.status(400).json({ error: "Enter your name." });
      return;
    }
    if (!isUniversityEmail(email)) {
      res.status(400).json({
        error: "Use a valid email address from an approved university domain.",
      });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ error: "Password must be at least 4 characters." });
      return;
    }

    if (!isEmailJsConfigured()) {
      res.status(503).json({ error: "Email verification is not configured on the server." });
      return;
    }
    const code = String(randomInt(100_000, 1_000_000));
    const challenge = await db.createRegistrationChallenge(name, email, password, code);
    if ("error" in challenge) {
      res.status(challenge.error.startsWith("Please wait") ? 429 : 409).json({
        error: challenge.error,
      });
      return;
    }
    if (challenge.replacedGraduateDocument) {
      await cleanGraduateDocument(
        challenge.replacedGraduateDocument.publicId,
        challenge.replacedGraduateDocument.mimeType,
      );
    }

    try {
      await sendRegistrationCode(email, name, code);
    } catch (error) {
      await db.clearRegistrationChallenge(email);
      console.error("[auth] Failed to send registration verification email:", error);
      res.status(502).json({ error: "Could not send the verification email. Please try again." });
      return;
    }

    res.status(200).json({ message: "Verification code sent." });
  } catch (error) {
    next(error);
  }
});

authRouter.post(
  "/auth/register-graduate",
  (req, res, next) => {
    graduateDocumentUpload.single("document")(req, res, (error) => {
      if (error instanceof multer.MulterError) {
        res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
          error:
            error.code === "LIMIT_FILE_SIZE"
              ? "The document must be 8 MB or smaller."
              : "Could not read the uploaded document.",
        });
        return;
      }
      if (error) {
        next(error);
        return;
      }
      next();
    });
  },
  async (req, res, next) => {
    let uploadedDocument: { publicId: string; mimeType: string } | undefined;
    try {
      const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      const email =
        typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password.trim() : "";
      const file = req.file;

      if (!name) {
        res.status(400).json({ error: "Enter your name." });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(400).json({ error: "Enter a valid email address." });
        return;
      }
      if (password.length < 4) {
        res.status(400).json({ error: "Password must be at least 4 characters." });
        return;
      }
      if (!file) {
        res.status(400).json({ error: "Upload a diploma or degree document." });
        return;
      }
      const mimeType = getGraduateDocumentMimeType(file.buffer);
      if (!mimeType) {
        res.status(415).json({
          error: "Upload a PDF, PNG, JPG, or WEBP document.",
        });
        return;
      }
      if (!isEmailJsConfigured()) {
        res.status(503).json({ error: "Email verification is not configured on the server." });
        return;
      }
      if (!isCloudinaryConfigured()) {
        res.status(503).json({
          error:
            "Graduate document storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.",
        });
        return;
      }
      const emailStatus = await db.checkRegistrationEmail(email);
      if ("error" in emailStatus) {
        res.status(emailStatus.error.startsWith("Please wait") ? 429 : 409).json({
          error: emailStatus.error,
        });
        return;
      }

      const code = String(randomInt(100_000, 1_000_000));
      const uploaded = await uploadGraduateDocument(file.buffer, mimeType);
      uploadedDocument = { publicId: uploaded.publicId, mimeType };
      const fileName = file.originalname.replace(/[\r\n]/g, "").split(/[\\/]/).pop() || "document";
      const challenge = await db.createRegistrationChallenge(name, email, password, code, {
        url: uploaded.url,
        publicId: uploaded.publicId,
        fileName: fileName.slice(0, 255),
        mimeType,
      });
      if ("error" in challenge) {
        await cleanGraduateDocument(uploaded.publicId, mimeType);
        res.status(challenge.error.startsWith("Please wait") ? 429 : 409).json({
          error: challenge.error,
        });
        return;
      }
      if (challenge.replacedGraduateDocument) {
        await cleanGraduateDocument(
          challenge.replacedGraduateDocument.publicId,
          challenge.replacedGraduateDocument.mimeType,
        );
      }

      try {
        await sendRegistrationCode(email, name, code);
      } catch (error) {
        await db.clearRegistrationChallenge(email);
        await cleanGraduateDocument(uploaded.publicId, mimeType);
        console.error("[auth] Failed to send graduate registration verification email:", error);
        res.status(502).json({ error: "Could not send the verification email. Please try again." });
        return;
      }

      res.status(200).json({ message: "Verification code sent." });
    } catch (error) {
      if (uploadedDocument) {
        await cleanGraduateDocument(uploadedDocument.publicId, uploadedDocument.mimeType);
      }
      next(error);
    }
  },
);

authRouter.post("/auth/register/verify", async (req, res, next) => {
  try {
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";

    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Enter a valid email address." });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: "Enter the 6-digit verification code." });
      return;
    }

    const verified = await db.verifyRegistrationChallenge(email, code);
    if ("error" in verified) {
      if (verified.graduateDocument) {
        await cleanGraduateDocument(
          verified.graduateDocument.publicId,
          verified.graduateDocument.mimeType,
        );
      }
      res.status(400).json({ error: verified.error });
      return;
    }

    const session = await db.createSession(verified.user.id);
    res.status(201).json({
      token: session.token,
      user: {
        id: verified.user.id,
        name: verified.user.name,
        email: verified.user.email,
      },
    });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/auth/login", async (req, res, next) => {
  try {
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password.trim() : "";

    const user = await db.authenticateUser(email, password);
    if (!user) {
      res.status(401).json({ error: "Email or password is incorrect." });
      return;
    }

    const session = await db.createSession(user.id);
    res.json({
      token: session.token,
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/auth/logout", async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    const match = header ? BEARER.exec(header) : null;
    if (match?.[1]) await db.deleteSession(match[1]);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});
