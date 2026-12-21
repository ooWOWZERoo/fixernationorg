import { isPreview } from "../../scripts/preview-safety.cjs";
import { v2 as cloudinary } from "cloudinary";

if (!isPreview()) cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export { cloudinary };

export async function uploadToR2(
  buffer: Buffer,
  originalName: string,
  mimeType: string,
  folder = "social"
): Promise<string> {
  if (isPreview()) throw new Error("[preview] Cloudinary uploads are disabled.");
  return new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ folder, resource_type: "image" }, (error, result) => {
        if (error || !result) return reject(error ?? new Error("Upload failed"));
        resolve(result.secure_url);
      })
      .end(buffer);
  });
}

export interface CloudinaryUploadResult {
  url: string;
  publicId: string;
  width: number | undefined;
  height: number | undefined;
  bytes: number | undefined;
}

export async function uploadToCloudinary(
  buffer: Buffer,
  folder = "campaign-assets"
): Promise<CloudinaryUploadResult> {
  if (isPreview()) throw new Error("[preview] Cloudinary uploads are disabled.");
  return new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ folder, resource_type: "image" }, (error, result) => {
        if (error || !result) return reject(error ?? new Error("Upload failed"));
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          bytes: result.bytes,
        });
      })
      .end(buffer);
  });
}
