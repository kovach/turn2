// Trust X-ExeDev-Email only behind the exe.dev proxy. Don't expose the
// application port directly to untrusted clients.
async function metadata(field: "email" | "comment"): Promise<string> {
  const res = await fetch(`https://reflection.int.exe.xyz/${field}`, {
    signal: AbortSignal.timeout(4000), redirect: "error",
  });
  if (!res.ok) throw new Error(`Reflection ${field}: ${res.status}`);
  const value = (await res.json())[field];
  if (typeof value !== "string") throw new Error(`Missing Reflection ${field}`);
  return value;
}

async function loadWriters(): Promise<Set<string>> {
  const [owner, comment] = await Promise.all([metadata("email"), metadata("comment")]);
  if (!owner.trim()) throw new Error("Missing VM owner");
  const writers = new Set([owner.trim().toLowerCase()]);
  for (const line of comment.split(/\r?\n/)) {
    const match = /^turn-writers:\s*(.*)$/i.exec(line.trim());
    if (!match) continue;
    for (const address of match[1]!.split(",")) {
      const email = address.trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+$/.test(email)) writers.add(email);
    }
  }
  return writers;
}

let cached: Promise<Set<string>> | undefined;
let expires = 0;
export async function canWrite(mode: "ro" | "rw" | "exe-auth", email: string | string[] | undefined): Promise<boolean> {
  if (mode !== "exe-auth") return mode === "rw";
  if (typeof email !== "string" || !email || email.includes(",")) return false;
  if (!cached || Date.now() >= expires) {
    expires = Date.now() + 60_000;
    cached = loadWriters().catch(error => {
      console.warn("Writer lookup failed; disabling writes", error);
      return new Set<string>();
    });
  }
  return (await cached).has(email.trim().toLowerCase());
}
