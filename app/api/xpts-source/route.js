import { LEGACY_XPTS_COOKIE, XPTS_SOURCE } from "../../../lib/xpts-source.mjs";

// Retire the previous switch without breaking clients with an old Settings tab.
export async function POST() {
  return Response.json({ ok: true, source: XPTS_SOURCE }, {
    headers: { "Set-Cookie": `${LEGACY_XPTS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure` },
  });
}
