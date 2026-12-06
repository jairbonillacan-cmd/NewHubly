import { SessionExpiredError } from "../../../../../server/composition/auth";
import { loadVerifiedAvatarBinary } from "../../../../../server/composition/profile";

export const dynamic = "force-dynamic";

const errorHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(
  request: Request,
  context: { params: Promise<{ userId: string }> },
): Promise<Response> {
  const { userId } = await context.params;
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  try {
    const media = await loadVerifiedAvatarBinary(userId, requestHeaders);
    if (!media) {
      return Response.json({ error: "Avatar no disponible." }, { status: 404, headers: errorHeaders });
    }
    return new Response(new Uint8Array(media.bytes), {
      status: 200,
      headers: {
        "Content-Type": media.contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=300",
        "Content-Disposition": "inline",
        "Content-Security-Policy": "sandbox",
        Vary: "Cookie",
      },
    });
  } catch (error) {
    if (error instanceof SessionExpiredError) {
      return Response.json({ error: "Tu sesión caducó." }, { status: 401, headers: errorHeaders });
    }
    console.error("[media/avatars] fallo inesperado", { name: (error as Error | null)?.name });
    return Response.json({ error: "No se pudo cargar el avatar." }, { status: 500, headers: errorHeaders });
  }
}
