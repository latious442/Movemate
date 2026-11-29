import { loadServerEnv } from "./loadEnv.js";
import path from "node:path";

loadServerEnv();
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, "..");
const dataFile = process.env.DATA_FILE
  ? path.resolve(serverRoot, process.env.DATA_FILE)
  : path.resolve(serverRoot, "data", "db.json");

export type StorageDriver = "file" | "cloudinary";

const isServerlessHost =
  process.env.VERCEL === "1" || process.env.NETLIFY === "true";
const requestedStorageDriver =
  process.env.STORAGE_DRIVER ?? (isServerlessHost ? "cloudinary" : "file");

if (requestedStorageDriver !== "file" && requestedStorageDriver !== "cloudinary") {
  throw new Error('STORAGE_DRIVER must be either "file" or "cloudinary".');
}
if (isServerlessHost && requestedStorageDriver !== "cloudinary") {
  throw new Error(
    "File storage is not persistent on Vercel/Netlify. Set STORAGE_DRIVER=cloudinary.",
  );
}
if (
  isServerlessHost &&
  (!process.env.CLOUDINARY_CLOUD_NAME ||
    !process.env.CLOUDINARY_API_KEY ||
    !process.env.CLOUDINARY_API_SECRET)
) {
  throw new Error(
    "Cloudinary storage is required on Vercel/Netlify. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.",
  );
}

const storageDriver: StorageDriver = requestedStorageDriver;

export const config = {
  port: Number(process.env.PORT ?? 3001),
  storageDriver,
  dataFile,
  messagesDataFile: path.resolve(path.dirname(dataFile), "messages.json"),
  graduateRegistrationsFile: path.resolve(
    path.dirname(dataFile),
    "graduate-registrations.json",
  ),
  corsOrigin: process.env.CORS_ORIGIN ?? "*",
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 8 * 1024 * 1024),
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
    folder: process.env.CLOUDINARY_FOLDER ?? "movemate",
  },
  emailJs: {
    serviceId: process.env.EMAILJS_SERVICE_ID,
    templateId: process.env.EMAILJS_TEMPLATE_ID,
    publicKey: process.env.EMAILJS_PUBLIC_KEY,
  },
  adminPassword: process.env.ADMIN_PASSWORD,
} as const;

export function isCloudinaryConfigured(): boolean {
  const { cloudName, apiKey, apiSecret } = config.cloudinary;
  return Boolean(cloudName && apiKey && apiSecret);
}

export function isEmailJsConfigured(): boolean {
  const { serviceId, templateId, publicKey } = config.emailJs;
  return Boolean(serviceId && templateId && publicKey);
}
