// Riot API client. Calls are spaced so a personal/dev key never hits its limits.

// shortcut: fixed pace under the 100 req / 2 min personal-key limit; read X-App-Rate-Limit if a production key raises it.
const GAP_MS = 1250;
let nextAt = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RiotError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** GET https://<route>.api.riotgames.com<path>; retries 429, 5xx and failed connections. */
export async function riot<T>(route: string, path: string, key: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const at = Math.max(nextAt, Date.now());
    nextAt = at + GAP_MS;
    await sleep(at - Date.now());
    const where = path.split('?')[0];
    let res: Response;
    try {
      res = await fetch(`https://${route}.api.riotgames.com${path}`, {
        headers: { 'X-Riot-Token': key },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      // No answer at all (DNS, reset, timeout): retry like a 5xx, then name the cause, since fetch only says "fetch failed".
      if (attempt < 5) {
        await sleep(2 ** attempt * 2000);
        continue;
      }
      const e = err as Error & { cause?: { code?: string; message?: string } };
      throw new Error(`Riot API unreachable on ${where}: ${e.cause?.code ?? e.cause?.message ?? e.name}`);
    }
    if (res.ok) return (await res.json()) as T;
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      const after = Number(res.headers.get('retry-after')) || 2 ** attempt * 2;
      await sleep(after * 1000);
      continue;
    }
    // Never log the key; the path holds only public IDs.
    throw new RiotError(res.status, `Riot API ${res.status} on ${where}`);
  }
}
