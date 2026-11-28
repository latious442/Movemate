import { promises as fs } from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { fetchRawJson, uploadRawJson } from "./cloudinary.js";
import { hashPassword, verifyPassword } from "./password.js";

export interface Item {
  id: string;
  ownerId?: string;
  name: string;
  category: string;
  quantity: number;
  notes: string;
  price: number;
  condition: string;
  university: string;
  campusPickup: boolean;
  localDelivery: boolean;
  photoUrl: string | null;
  photoPublicId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
  favoriteItemIds: string[];
}

export interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  favoriteCount: number;
}

export interface Session {
  token: string;
  userId: string;
  createdAt: string;
}

export interface AdminSession {
  token: string;
  createdAt: string;
}

export interface RegistrationChallenge {
  name: string;
  email: string;
  passwordHash: string;
  codeHash: string;
  expiresAt: string;
  attemptsRemaining: number;
  lastSentAt: string;
  graduateDocument?: {
    url: string;
    publicId: string;
    fileName: string;
    mimeType: string;
  };
}

export interface GraduateRegistration {
  userId: string;
  name: string;
  email: string;
  documentUrl: string;
  documentPublicId: string;
  documentFileName: string;
  documentMimeType: string;
  createdAt: string;
  status?: "Pending review" | "Approved" | "Rejected";
}

export interface GraduateDocumentAsset {
  publicId: string;
  mimeType: string;
}

export type GraduateApplicationStatus =
  | "Pending review"
  | "Pending email verification"
  | "Approved"
  | "Rejected";

export interface AdminGraduateApplication {
  id: string;
  name: string;
  email: string;
  documentPublicId: string;
  documentFileName: string;
  documentMimeType: string;
  createdAt: string;
  status: GraduateApplicationStatus;
}

export interface Database {
  items: Item[];
  users: User[];
  sessions: Session[];
  adminSessions: AdminSession[];
  registrationChallenges: RegistrationChallenge[];
}

const EMPTY: Database = {
  items: [],
  users: [],
  sessions: [],
  adminSessions: [],
  registrationChallenges: [],
};

function normalizeDb(parsed: Partial<Database>): Database {
  return {
    items: Array.isArray(parsed.items) ? parsed.items : [],
    users: Array.isArray(parsed.users)
      ? parsed.users.map((user) => ({
          ...user,
          favoriteItemIds: Array.isArray(user.favoriteItemIds)
            ? [...new Set(user.favoriteItemIds.filter((id) => typeof id === "string"))]
            : [],
        }))
      : [],
    sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    adminSessions: Array.isArray(parsed.adminSessions) ? parsed.adminSessions : [],
    registrationChallenges: Array.isArray(parsed.registrationChallenges)
      ? parsed.registrationChallenges
      : [],
  };
}

function normalizeItem(raw: Item): Item {
  return {
    ...raw,
    price: typeof raw.price === "number" ? raw.price : 0,
    condition: raw.condition || "Good",
    university: raw.university || "",
    campusPickup: raw.campusPickup === true,
    localDelivery: raw.localDelivery === true,
  };
}

export interface Store {
  read(): Promise<Database>;
  write(db: Database): Promise<void>;
}

class FileStore implements Store {
  constructor(private readonly file: string) {}

  async read(): Promise<Database> {
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as Partial<Database>;
      return normalizeDb(parsed);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return structuredClone(EMPTY);
      }
      throw error;
    }
  }

  async write(db: Database): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, `${JSON.stringify(db, null, 2)}\n`, "utf8");
  }
}

class CloudinaryStore implements Store {
  private readonly publicId: string;

  constructor(folder: string) {
    this.publicId = `${folder}/db.json`;
  }

  async read(): Promise<Database> {
    const db = await fetchRawJson<Partial<Database>>(this.publicId);
    return db ? normalizeDb(db) : structuredClone(EMPTY);
  }

  async write(db: Database): Promise<void> {
    await uploadRawJson(this.publicId, Buffer.from(JSON.stringify(db), "utf8"));
  }
}

interface GraduateRegistrationStore {
  read(): Promise<GraduateRegistration[]>;
  write(registrations: GraduateRegistration[]): Promise<void>;
}

class FileGraduateRegistrationStore implements GraduateRegistrationStore {
  constructor(private readonly file: string) {}

  async read(): Promise<GraduateRegistration[]> {
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        throw new Error(`Graduate registrations in ${this.file} must be a JSON array.`);
      }
      return parsed as GraduateRegistration[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async write(registrations: GraduateRegistration[]): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, `${JSON.stringify(registrations, null, 2)}\n`, "utf8");
  }
}

class CloudinaryGraduateRegistrationStore implements GraduateRegistrationStore {
  private readonly publicId: string;

  constructor(folder: string) {
    this.publicId = `${folder}/graduate-registrations.json`;
  }

  async read(): Promise<GraduateRegistration[]> {
    const registrations = await fetchRawJson<unknown>(this.publicId);
    if (registrations === null) return [];
    if (!Array.isArray(registrations)) {
      throw new Error("Graduate registrations stored in Cloudinary must be a JSON array.");
    }
    return registrations as GraduateRegistration[];
  }

  async write(registrations: GraduateRegistration[]): Promise<void> {
    await uploadRawJson(this.publicId, Buffer.from(JSON.stringify(registrations), "utf8"));
  }
}

export function createStore(): Store {
  return config.storageDriver === "cloudinary"
    ? new CloudinaryStore(config.cloudinary.folder)
    : new FileStore(config.dataFile);
}

function createGraduateRegistrationStore(): GraduateRegistrationStore {
  return config.storageDriver === "cloudinary"
    ? new CloudinaryGraduateRegistrationStore(config.cloudinary.folder)
    : new FileGraduateRegistrationStore(config.graduateRegistrationsFile);
}

/**
 * Serializes read/modify/write cycles through a single promise chain so
 * concurrent requests cannot clobber each other (important for the JSON file
 * and the remote Cloudinary-backed store alike).
 */
export class JsonDb {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly graduateRegistrationStore: GraduateRegistrationStore,
  ) {}

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  listItems(): Promise<Item[]> {
    return this.run(async () => (await this.store.read()).items.map(normalizeItem));
  }

  getAdminCounts(): Promise<{ posts: number; users: number; graduates: number }> {
    return this.run(async () => {
      const [db, graduateRegistrations] = await Promise.all([
        this.store.read(),
        this.graduateRegistrationStore.read(),
      ]);
      const registeredEmails = new Set(graduateRegistrations.map((entry) => entry.email));
      const pendingGraduateCount = db.registrationChallenges.filter(
        (challenge) =>
          challenge.graduateDocument && !registeredEmails.has(challenge.email),
      ).length;
      return {
        posts: db.items.length,
        users: db.users.length,
        graduates: graduateRegistrations.length + pendingGraduateCount,
      };
    });
  }

  listAdminGraduateApplications(): Promise<AdminGraduateApplication[]> {
    return this.run(async () => {
      const [db, registrations] = await Promise.all([
        this.store.read(),
        this.graduateRegistrationStore.read(),
      ]);
      const registeredEmails = new Set(registrations.map((entry) => entry.email));
      const submitted: AdminGraduateApplication[] = registrations.map((registration) => ({
        id: registration.userId,
        name: registration.name,
        email: registration.email,
        documentPublicId: registration.documentPublicId,
        documentFileName: registration.documentFileName,
        documentMimeType: registration.documentMimeType,
        createdAt: registration.createdAt,
        status: registration.status ?? "Pending review",
      }));
      const pending = db.registrationChallenges.flatMap((challenge) => {
        if (!challenge.graduateDocument || registeredEmails.has(challenge.email)) return [];
        return [{
          id: `pending:${challenge.email}`,
          name: challenge.name,
          email: challenge.email,
          documentPublicId: challenge.graduateDocument.publicId,
          documentFileName: challenge.graduateDocument.fileName,
          documentMimeType: challenge.graduateDocument.mimeType,
          createdAt: challenge.lastSentAt,
          status: "Pending email verification" as const,
        }];
      });

      return [...submitted, ...pending].sort(
        (first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt),
      );
    });
  }

  updateGraduateApplicationStatus(
    userId: string,
    status: Extract<GraduateApplicationStatus, "Approved" | "Rejected">,
  ): Promise<"updated" | "not_found"> {
    return this.run(async () => {
      const registrations = await this.graduateRegistrationStore.read();
      const registration = registrations.find((entry) => entry.userId === userId);
      if (!registration) return "not_found";

      registration.status = status;
      await this.graduateRegistrationStore.write(registrations);
      return "updated";
    });
  }

  listAdminPosts(): Promise<
    (Item & { ownerName: string | null; ownerEmail: string | null })[]
  > {
    return this.run(async () => {
      const db = await this.store.read();
      return db.items.map((rawItem) => {
        const owner = db.users.find((user) => user.id === rawItem.ownerId);
        return {
          ...normalizeItem(rawItem),
          ownerName: owner?.name ?? null,
          ownerEmail: owner?.email ?? null,
        };
      });
    });
  }

  listAdminUsers(): Promise<
    AdminUserRecord[]
  > {
    return this.run(async () =>
      (await this.store.read()).users.map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.createdAt,
        favoriteCount: user.favoriteItemIds.length,
      })),
    );
  }

  createAdminUser(
    name: string,
    email: string,
    password: string,
  ): Promise<{ user: AdminUserRecord } | { error: "duplicate" }> {
    return this.run(async () => {
      const db = await this.store.read();
      if (db.users.some((user) => user.email === email)) return { error: "duplicate" };

      const user: User = {
        id: crypto.randomUUID(),
        name,
        email,
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString(),
        favoriteItemIds: [],
      };
      db.users.push(user);
      await this.store.write(db);
      return {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          createdAt: user.createdAt,
          favoriteCount: 0,
        },
      };
    });
  }

  updateAdminUser(
    id: string,
    name: string,
    email: string,
    password?: string,
  ): Promise<
    { user: AdminUserRecord } | { error: "duplicate" } | { error: "not_found" }
  > {
    return this.run(async () => {
      const db = await this.store.read();
      const user = db.users.find((entry) => entry.id === id);
      if (!user) return { error: "not_found" };
      if (db.users.some((entry) => entry.id !== id && entry.email === email)) {
        return { error: "duplicate" };
      }

      user.name = name;
      user.email = email;
      if (password) {
        user.passwordHash = hashPassword(password);
        db.sessions = db.sessions.filter((session) => session.userId !== id);
      }
      await this.store.write(db);
      return {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          createdAt: user.createdAt,
          favoriteCount: user.favoriteItemIds.length,
        },
      };
    });
  }

  deleteAdminUser(
    id: string,
  ): Promise<{ items: Item[]; graduateDocuments: GraduateDocumentAsset[] } | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const userIndex = db.users.findIndex((entry) => entry.id === id);
      if (userIndex === -1) return undefined;

      const [user] = db.users.splice(userIndex, 1);
      if (!user) return undefined;
      const removedItems = db.items.filter((item) => item.ownerId === id);
      const removedItemIds = new Set(removedItems.map((item) => item.id));
      db.items = db.items.filter((item) => item.ownerId !== id);
      db.sessions = db.sessions.filter((session) => session.userId !== id);
      const graduateDocuments: GraduateDocumentAsset[] = [];
      const registrations = await this.graduateRegistrationStore.read();
      const remainingRegistrations = registrations.filter((registration) => {
        if (registration.userId !== id && registration.email !== user.email) return true;
        graduateDocuments.push({
          publicId: registration.documentPublicId,
          mimeType: registration.documentMimeType,
        });
        return false;
      });
      if (remainingRegistrations.length !== registrations.length) {
        await this.graduateRegistrationStore.write(remainingRegistrations);
      }
      db.registrationChallenges = db.registrationChallenges.filter(
        (challenge) => {
          if (challenge.email !== user.email) return true;
          if (challenge.graduateDocument) {
            graduateDocuments.push({
              publicId: challenge.graduateDocument.publicId,
              mimeType: challenge.graduateDocument.mimeType,
            });
          }
          return false;
        },
      );
      for (const remainingUser of db.users) {
        remainingUser.favoriteItemIds = remainingUser.favoriteItemIds.filter(
          (itemId) => !removedItemIds.has(itemId),
        );
      }

      await this.store.write(db);
      return { items: removedItems, graduateDocuments };
    });
  }

  deleteAdminGraduateApplication(id: string): Promise<GraduateDocumentAsset[] | undefined> {
    return this.run(async () => {
      const registrations = await this.graduateRegistrationStore.read();
      const registrationIndex = registrations.findIndex((entry) => entry.userId === id);
      if (registrationIndex !== -1) {
        const [registration] = registrations.splice(registrationIndex, 1);
        await this.graduateRegistrationStore.write(registrations);
        return registration
          ? [{ publicId: registration.documentPublicId, mimeType: registration.documentMimeType }]
          : [];
      }

      const pendingEmail = id.startsWith("pending:") ? id.slice("pending:".length) : null;
      if (!pendingEmail) return undefined;
      const db = await this.store.read();
      const challenge = db.registrationChallenges.find((entry) => entry.email === pendingEmail);
      if (!challenge?.graduateDocument) return undefined;

      db.registrationChallenges = db.registrationChallenges.filter(
        (entry) => entry.email !== pendingEmail,
      );
      await this.store.write(db);
      return [{
        publicId: challenge.graduateDocument.publicId,
        mimeType: challenge.graduateDocument.mimeType,
      }];
    });
  }

  enrichItemsWithOwnerName(items: Item[]): Promise<(Item & { ownerName?: string })[]> {
    return this.run(async () => {
      const db = await this.store.read();
      return items.map((item) => {
        const user = item.ownerId
          ? db.users.find((u) => u.id === item.ownerId)
          : undefined;
        return { ...item, ownerName: user?.name };
      });
    });
  }

  getItem(id: string): Promise<Item | undefined> {
    return this.run(async () => {
      const item = (await this.store.read()).items.find((entry) => entry.id === id);
      return item ? normalizeItem(item) : undefined;
    });
  }

  createItem(
    input: Omit<Item, "id" | "createdAt" | "updatedAt" | "ownerId"> & { ownerId: string },
  ): Promise<Item> {
    return this.run(async () => {
      const db = await this.store.read();
      const now = new Date().toISOString();
      const item: Item = {
        ...input,
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      db.items.push(item);
      await this.store.write(db);
      return item;
    });
  }

  listItemsByOwner(ownerId: string): Promise<Item[]> {
    return this.run(async () =>
      (await this.store.read()).items
        .filter((entry) => entry.ownerId === ownerId)
        .map(normalizeItem),
    );
  }

  updateItem(
    id: string,
    ownerId: string,
    patch: Partial<Omit<Item, "id" | "createdAt" | "ownerId">>,
  ): Promise<Item | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const item = db.items.find((entry) => entry.id === id);
      if (!item || item.ownerId !== ownerId) return undefined;
      Object.assign(item, patch, { updatedAt: new Date().toISOString() });
      await this.store.write(db);
      return item;
    });
  }

  deleteItem(id: string, ownerId: string): Promise<Item | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const index = db.items.findIndex((entry) => entry.id === id);
      if (index === -1) return undefined;
      if (db.items[index]?.ownerId !== ownerId) return undefined;
      const [removed] = db.items.splice(index, 1);
      for (const user of db.users) {
        user.favoriteItemIds = user.favoriteItemIds.filter((favoriteId) => favoriteId !== id);
      }
      await this.store.write(db);
      return removed;
    });
  }

  deleteAdminItem(id: string): Promise<Item | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const index = db.items.findIndex((entry) => entry.id === id);
      if (index === -1) return undefined;
      const [removed] = db.items.splice(index, 1);
      for (const user of db.users) {
        user.favoriteItemIds = user.favoriteItemIds.filter((favoriteId) => favoriteId !== id);
      }
      await this.store.write(db);
      return removed;
    });
  }

  listFavoriteItemIds(userId: string): Promise<string[]> {
    return this.run(async () => {
      const user = (await this.store.read()).users.find((entry) => entry.id === userId);
      return user ? [...user.favoriteItemIds] : [];
    });
  }

  setFavoriteItem(userId: string, itemId: string, favorite: boolean): Promise<boolean> {
    return this.run(async () => {
      const db = await this.store.read();
      const user = db.users.find((entry) => entry.id === userId);
      if (!user || !db.items.some((entry) => entry.id === itemId)) return false;

      const index = user.favoriteItemIds.indexOf(itemId);
      if (favorite && index === -1) {
        user.favoriteItemIds.push(itemId);
        await this.store.write(db);
      } else if (!favorite && index !== -1) {
        user.favoriteItemIds.splice(index, 1);
        await this.store.write(db);
      }
      return true;
    });
  }

  createRegistrationChallenge(
    name: string,
    email: string,
    password: string,
    code: string,
    graduateDocument?: RegistrationChallenge["graduateDocument"],
  ): Promise<
    { ok: true; replacedGraduateDocument?: RegistrationChallenge["graduateDocument"] } |
    { error: string }
  > {
    return this.run(async () => {
      const db = await this.store.read();
      if (db.users.some((user) => user.email === email)) {
        return { error: "An account with this email already exists." };
      }

      const existing = db.registrationChallenges.find((challenge) => challenge.email === email);
      const now = Date.now();
      if (existing && now - Date.parse(existing.lastSentAt) < 60_000) {
        return { error: "Please wait a minute before requesting another code." };
      }
      const replacedGraduateDocument = existing?.graduateDocument;

      db.registrationChallenges = db.registrationChallenges.filter(
        (challenge) => challenge.email !== email,
      );
      db.registrationChallenges.push({
        name,
        email,
        passwordHash: hashPassword(password),
        codeHash: hashPassword(code),
        expiresAt: new Date(now + 10 * 60_000).toISOString(),
        attemptsRemaining: 5,
        lastSentAt: new Date(now).toISOString(),
        ...(graduateDocument ? { graduateDocument } : {}),
      });
      await this.store.write(db);
      return {
        ok: true,
        ...(replacedGraduateDocument ? { replacedGraduateDocument } : {}),
      };
    });
  }

  checkRegistrationEmail(email: string): Promise<{ error: string } | { ok: true }> {
    return this.run(async () => {
      const db = await this.store.read();
      if (db.users.some((user) => user.email === email)) {
        return { error: "An account with this email already exists." };
      }

      const existing = db.registrationChallenges.find((challenge) => challenge.email === email);
      if (existing && Date.now() - Date.parse(existing.lastSentAt) < 60_000) {
        return { error: "Please wait a minute before requesting another code." };
      }

      return { ok: true };
    });
  }

  clearRegistrationChallenge(email: string): Promise<void> {
    return this.run(async () => {
      const db = await this.store.read();
      const next = db.registrationChallenges.filter((challenge) => challenge.email !== email);
      if (next.length !== db.registrationChallenges.length) {
        db.registrationChallenges = next;
        await this.store.write(db);
      }
    });
  }

  verifyRegistrationChallenge(
    email: string,
    code: string,
  ): Promise<
    { user: User } |
    { error: string; graduateDocument?: RegistrationChallenge["graduateDocument"] }
  > {
    return this.run(async () => {
      const db = await this.store.read();
      const challenge = db.registrationChallenges.find((entry) => entry.email === email);
      if (!challenge) return { error: "Request a new verification code." };

      if (Date.parse(challenge.expiresAt) <= Date.now()) {
        const graduateDocument = challenge.graduateDocument;
        db.registrationChallenges = db.registrationChallenges.filter(
          (entry) => entry.email !== email,
        );
        await this.store.write(db);
        return {
          error: "This verification code has expired. Request a new one.",
          ...(graduateDocument ? { graduateDocument } : {}),
        };
      }

      if (!verifyPassword(code, challenge.codeHash)) {
        challenge.attemptsRemaining -= 1;
        if (challenge.attemptsRemaining <= 0) {
          db.registrationChallenges = db.registrationChallenges.filter(
            (entry) => entry.email !== email,
          );
        }
        await this.store.write(db);
        return {
          error:
            challenge.attemptsRemaining <= 0
              ? "Too many incorrect attempts. Request a new code."
              : "That verification code is incorrect.",
          ...(challenge.attemptsRemaining <= 0 && challenge.graduateDocument
            ? { graduateDocument: challenge.graduateDocument }
            : {}),
        };
      }

      if (db.users.some((user) => user.email === email)) {
        const graduateDocument = challenge.graduateDocument;
        db.registrationChallenges = db.registrationChallenges.filter(
          (entry) => entry.email !== email,
        );
        await this.store.write(db);
        return {
          error: "An account with this email already exists.",
          ...(graduateDocument ? { graduateDocument } : {}),
        };
      }

      const user: User = {
        id: crypto.randomUUID(),
        name: challenge.name,
        email: challenge.email,
        passwordHash: challenge.passwordHash,
        createdAt: new Date().toISOString(),
        favoriteItemIds: [],
      };
      if (challenge.graduateDocument) {
        const registrations = await this.graduateRegistrationStore.read();
        const nextRegistrations = registrations.filter(
          (entry) => entry.email !== challenge.email,
        );
        nextRegistrations.push({
          userId: user.id,
          name: user.name,
          email: user.email,
          documentUrl: challenge.graduateDocument.url,
          documentPublicId: challenge.graduateDocument.publicId,
          documentFileName: challenge.graduateDocument.fileName,
          documentMimeType: challenge.graduateDocument.mimeType,
          createdAt: user.createdAt,
        });
        await this.graduateRegistrationStore.write(nextRegistrations);
      }
      db.users.push(user);
      db.registrationChallenges = db.registrationChallenges.filter(
        (entry) => entry.email !== email,
      );
      await this.store.write(db);
      return { user };
    });
  }

  authenticateUser(email: string, password: string): Promise<User | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const user = db.users.find((u) => u.email === email);
      if (!user || !verifyPassword(password, user.passwordHash)) return undefined;
      return user;
    });
  }

  createSession(userId: string): Promise<Session> {
    return this.run(async () => {
      const db = await this.store.read();
      const session: Session = {
        token: crypto.randomUUID(),
        userId,
        createdAt: new Date().toISOString(),
      };
      db.sessions.push(session);
      await this.store.write(db);
      return session;
    });
  }

  createAdminSession(): Promise<AdminSession> {
    return this.run(async () => {
      const db = await this.store.read();
      const session: AdminSession = {
        token: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      };
      db.adminSessions.push(session);
      await this.store.write(db);
      return session;
    });
  }

  hasAdminSession(token: string): Promise<boolean> {
    return this.run(async () => {
      const session = (await this.store.read()).adminSessions.find(
        (entry) => entry.token === token,
      );
      if (!session) return false;
      const age = Date.now() - Date.parse(session.createdAt);
      return Number.isFinite(age) && age >= 0 && age < 30 * 24 * 60 * 60 * 1000;
    });
  }

  deleteAdminSession(token: string): Promise<void> {
    return this.run(async () => {
      const db = await this.store.read();
      const index = db.adminSessions.findIndex((session) => session.token === token);
      if (index === -1) return;
      db.adminSessions.splice(index, 1);
      await this.store.write(db);
    });
  }

  getUserBySessionToken(
    token: string,
  ): Promise<Pick<User, "id" | "name" | "email"> | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const session = db.sessions.find((s) => s.token === token);
      if (!session) return undefined;
      const user = db.users.find((u) => u.id === session.userId);
      if (!user) return undefined;
      return { id: user.id, name: user.name, email: user.email };
    });
  }

  getUser(id: string): Promise<Pick<User, "id" | "name"> | undefined> {
    return this.run(async () => {
      const user = (await this.store.read()).users.find((entry) => entry.id === id);
      return user ? { id: user.id, name: user.name } : undefined;
    });
  }

  getUserIdBySessionToken(token: string): Promise<string | undefined> {
    return this.run(async () => {
      const db = await this.store.read();
      const session = db.sessions.find((entry) => entry.token === token);
      if (!session || !db.users.some((user) => user.id === session.userId)) return undefined;
      return session.userId;
    });
  }

  deleteSession(token: string): Promise<void> {
    return this.run(async () => {
      const db = await this.store.read();
      const index = db.sessions.findIndex((s) => s.token === token);
      if (index === -1) return;
      db.sessions.splice(index, 1);
      await this.store.write(db);
    });
  }
}

export const db = new JsonDb(createStore(), createGraduateRegistrationStore());
