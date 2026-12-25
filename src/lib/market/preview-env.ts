import { isPreview } from "../../../scripts/preview-safety.cjs";

/** True on the Preview site, where uploads are off and listing media must come from the Cloudinary host. */
export const onPreviewSite = (): boolean => isPreview();
