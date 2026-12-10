import { cx } from "../lib/format";

export function Avatar({ name, src, className = "size-7 text-xs" }: { name: string; src?: string | null; className?: string }) {
  if (src) return <img src={src} alt="" className={cx("shrink-0 rounded-full object-cover", className)} />;
  return (
    <span className={cx("flex shrink-0 items-center justify-center rounded-full bg-slate-blue font-semibold text-white", className)}>
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Downsize an image file in the browser to a square PNG/WebP data URL (avatars are stored inline). */
export async function imageToAvatarDataUrl(file: File, size = 256): Promise<string> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  const webp = canvas.toDataURL("image/webp", 0.85);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
}
