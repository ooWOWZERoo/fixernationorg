import { useRef, useState } from "react";

export interface ProductMediaRow {
  id: string;
  kind: "IMAGE" | "VIDEO";
  url: string;
}

const MAX_VIDEO = 500 * 1024 * 1024;

export function ProductMediaSection({
  productId,
  initial,
}: {
  productId: string;
  initial: ProductMediaRow[];
}) {
  const [items, setItems] = useState<ProductMediaRow[]>(initial);
  const [busy, setBusy] = useState<null | "image" | "video">(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const base = `/api/admin/products/${productId}/media`;

  async function reload() {
    const res = await fetch(base);
    if (res.ok) setItems(await res.json());
  }

  async function attach(kind: "IMAGE" | "VIDEO", url: string) {
    const res = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, url }),
    });
    if (!res.ok) throw new Error("Uploaded, but saving it to the product failed.");
    await reload();
  }

  async function onImages(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    setBusy("image");
    setError(null);
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/admin/media/upload", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(`${file.name}: ${data.error ?? "upload failed."}`);
        await attach("IMAGE", data.url);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(null);
      if (imageRef.current) imageRef.current.value = "";
    }
  }

  async function onVideo(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_VIDEO) {
      setError("That video is over 500 MB. Compress or trim it first.");
      if (videoRef.current) videoRef.current.value = "";
      return;
    }
    setBusy("video");
    setProgress(0);
    setError(null);
    try {
      const sigRes = await fetch("/api/admin/products/video-signature", { method: "POST" });
      if (!sigRes.ok) throw new Error("Could not get upload authorization.");
      const { timestamp, signature, apiKey, cloudName, folder } = await sigRes.json();
      const fd = new FormData();
      fd.append("file", file);
      fd.append("api_key", apiKey);
      fd.append("timestamp", timestamp);
      fd.append("signature", signature);
      fd.append("folder", folder);
      const url = await new Promise<string>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `https://api.cloudinary.com/v1_1/${cloudName}/video/upload`);
        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable) setProgress(Math.round((evt.loaded / evt.total) * 100));
        };
        xhr.onload = () =>
          xhr.status >= 200 && xhr.status < 300
            ? resolve(JSON.parse(xhr.responseText).secure_url)
            : reject(new Error("Video upload failed."));
        xhr.onerror = () => reject(new Error("Network error during video upload."));
        xhr.send(fd);
      });
      await attach("VIDEO", url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(null);
      if (videoRef.current) videoRef.current.value = "";
    }
  }

  async function move(mediaId: string, direction: "up" | "down") {
    await fetch(base, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaId, direction }),
    });
    await reload();
  }

  async function remove(mediaId: string) {
    if (!window.confirm("Remove this from the product?")) return;
    await fetch(`${base}?mediaId=${encodeURIComponent(mediaId)}`, { method: "DELETE" });
    await reload();
  }

  const btn =
    "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700";

  return (
    <div className="mt-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">More pictures and videos</h2>
      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        These show in a gallery on the product page, in the order below. The main image above still
        appears on cards and lists.
      </p>

      {items.length > 0 && (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((m, i) => (
            <li key={m.id} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700">
              {m.kind === "IMAGE" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.url} alt="" className="h-24 w-full rounded object-cover" />
              ) : (
                <video src={m.url} className="h-24 w-full rounded bg-black object-cover" muted preload="metadata" />
              )}
              <div className="mt-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-500 dark:text-slate-400">{m.kind === "VIDEO" ? "Video" : "Picture"}</span>
                <span className="flex items-center gap-2">
                  <button type="button" disabled={i === 0} onClick={() => move(m.id, "up")} className="text-slate-500 hover:text-navy disabled:opacity-30 dark:text-slate-400 dark:hover:text-sky-300" aria-label="Move earlier">←</button>
                  <button type="button" disabled={i === items.length - 1} onClick={() => move(m.id, "down")} className="text-slate-500 hover:text-navy disabled:opacity-30 dark:text-slate-400 dark:hover:text-sky-300" aria-label="Move later">→</button>
                  <button type="button" onClick={() => remove(m.id)} className="text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-300">Remove</button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className={btn} disabled={busy !== null} onClick={() => imageRef.current?.click()}>
          {busy === "image" ? "Uploading…" : "Add pictures"}
        </button>
        <button type="button" className={btn} disabled={busy !== null} onClick={() => videoRef.current?.click()}>
          {busy === "video" ? `Uploading video… ${progress}%` : "Add a video"}
        </button>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Pictures: JPEG, PNG, GIF or WebP, up to 10 MB each (pick several at once). Video: MP4, WebM or MOV, up to 500 MB.
        </span>
        <input ref={imageRef} type="file" multiple accept="image/jpeg,image/png,image/gif,image/webp" className="hidden" onChange={onImages} />
        <input ref={videoRef} type="file" accept="video/mp4,video/webm,video/quicktime" className="hidden" onChange={onVideo} />
      </div>
      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-300">{error}</p>}
    </div>
  );
}
