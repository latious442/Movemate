import { v2 as cloudinary } from "cloudinary";
import { config, isCloudinaryConfigured } from "./config.js";

let configured = false;

function client() {
  if (!isCloudinaryConfigured()) {
    throw new Error(
      "Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.",
    );
  }
  if (!configured) {
    cloudinary.config({
      cloud_name: config.cloudinary.cloudName,
      api_key: config.cloudinary.apiKey,
      api_secret: config.cloudinary.apiSecret,
      secure: true,
    });
    configured = true;
  }
  return cloudinary;
}

export interface UploadedImage {
  url: string;
  publicId: string;
  width?: number;
  height?: number;
  bytes?: number;
  format?: string;
}

export function uploadImage(buffer: Buffer, folder = config.cloudinary.folder): Promise<UploadedImage> {
  const cl = client();
  return new Promise((resolve, reject) => {
    const stream = cl.uploader.upload_stream(
      { folder, resource_type: "image", overwrite: false },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Cloudinary upload failed"));
          return;
        }
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          bytes: result.bytes,
          format: result.format,
        });
      },
    );
    stream.end(buffer);
  });
}

export function uploadGraduateDocument(
  buffer: Buffer,
  mimeType: string,
): Promise<UploadedImage> {
  const cl = client();
  const resourceType = mimeType === "application/pdf" ? "raw" : "image";
  return new Promise((resolve, reject) => {
    const stream = cl.uploader.upload_stream(
      {
        folder: `${config.cloudinary.folder}/graduate-documents`,
        resource_type: resourceType,
        type: "authenticated",
        access_mode: "authenticated",
        overwrite: false,
      },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Graduate document upload failed"));
          return;
        }
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          bytes: result.bytes,
          format: result.format,
        });
      },
    );
    stream.end(buffer);
  });
}

export async function destroyGraduateDocument(
  publicId: string,
  mimeType: string,
): Promise<void> {
  const resourceType = mimeType === "application/pdf" ? "raw" : "image";
  await client().uploader.destroy(publicId, {
    resource_type: resourceType,
    type: "authenticated",
    invalidate: true,
  });
}

export function getGraduateDocumentPreviewUrl(
  publicId: string,
  mimeType: string,
): string {
  const cl = client();
  const formatByMimeType: Record<string, string> = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };
  const format = formatByMimeType[mimeType];
  if (!format) throw new Error("Unsupported graduate document type.");

  return cl.utils.private_download_url(publicId, format, {
    resource_type: mimeType === "application/pdf" ? "raw" : "image",
    type: "authenticated",
    expires_at: Math.floor(Date.now() / 1000) + 5 * 60,
    attachment: false,
  });
}

export async function destroyImage(publicId: string): Promise<void> {
  await client().uploader.destroy(publicId, { resource_type: "image", invalidate: true });
}

/**
 * Cloudinary can also store the JSON database as a raw asset. This is what makes
 * the app persistent on serverless hosts (Vercel/Netlify) where the local
 * filesystem is read-only and ephemeral.
 */
export async function uploadRawJson(
  publicId: string,
  data: Buffer,
): Promise<void> {
  const cl = client();
  await new Promise<void>((resolve, reject) => {
    const stream = cl.uploader.upload_stream(
      { resource_type: "raw", public_id: publicId, overwrite: true, invalidate: true },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Cloudinary raw upload failed"));
          return;
        }
        resolve();
      },
    );
    stream.end(data);
  });
}

function cloudinaryHttpCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const topLevelCode = (error as { http_code?: unknown }).http_code;
  if (typeof topLevelCode === "number") return topLevelCode;
  const nestedError = (error as { error?: unknown }).error;
  if (!nestedError || typeof nestedError !== "object") return undefined;
  const nestedCode = (nestedError as { http_code?: unknown }).http_code;
  return typeof nestedCode === "number" ? nestedCode : undefined;
}

function isTransientCloudinaryError(error: unknown): boolean {
  const httpCode = cloudinaryHttpCode(error);
  return (
    typeof httpCode !== "number" ||
    httpCode === 420 ||
    httpCode === 429 ||
    (httpCode >= 500 && httpCode < 600)
  );
}

async function retryTransient<T>(task: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= 2 || !isTransientCloudinaryError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
    }
  }
}

export async function fetchRawJson<T>(publicId: string): Promise<T | null> {
  const cl = client();
  // Cloudinary's CDN caches raw assets by path and ignores query strings, so a
  // plain delivery URL keeps serving a stale copy after an overwrite (which
  // makes read-modify-write cycles lose data). Look up the current version via
  // the Admin API and read the versioned URL, which changes on every upload.
  let version: number | undefined;
  let secureUrl: string | undefined;
  try {
    const resource = await retryTransient(() =>
      cl.api.resource(publicId, {
        resource_type: "raw",
        type: "upload",
      }),
    );
    version = resource.version;
    secureUrl = resource.secure_url;
  } catch (error) {
    if (cloudinaryHttpCode(error) === 404) return null;
    throw error;
  }
  const url =
    secureUrl ??
    cl.utils.url(publicId, {
      resource_type: "raw",
      type: "upload",
      secure: true,
      version,
    });
  const contents = await retryTransient(async () => {
    const res = await fetch(url, { cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) {
      const error = new Error(`Failed to read Cloudinary asset (${res.status})`) as Error & {
        http_code: number;
      };
      error.http_code = res.status;
      throw error;
    }
    return res;
  });
  return contents ? ((await contents.json()) as T) : null;
}

export { client as cloudinaryClient };
