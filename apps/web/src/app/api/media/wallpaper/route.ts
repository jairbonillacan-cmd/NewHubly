import { SessionExpiredError } from "../../../../server/composition/auth";
import { loadVerifiedWallpaperBinary } from "../../../../server/composition/wallpaper-storage";

export const dynamic = "force-dynamic";

const errorHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request): Promise<Response> {
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  try {
    const media = await loadVerifiedWallpaperBinary(requestHeaders);
    if (!media) {
      return Response.json({ error: "Fondo no disponible." }, { status: 404, headers: errorHeaders });
    }
    return new Response(new Uint8Array(media.bytes), {
      status: 200,
      headers: {
        "Content-Type": media.contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Content-Disposition": "inline",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch (error) {
    if (error instanceof SessionExpiredError) {
      return Response.json({ error: "Tu sesión caducó." }, { status: 401, headers: errorHeaders });
    }
    console.error("[media/wallpaper] fallo inesperado", { name: (error as Error | null)?.name });
    return Response.json({ error: "No se pudo cargar tu fondo." }, { status: 500, headers: errorHeaders });
  }
}
