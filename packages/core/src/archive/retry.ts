export class FloodDelay extends Error {
  constructor(readonly seconds: number) {
    super(`FLOOD_WAIT_${seconds}`);
  }
}
export class ExpiredReference extends Error {}

export async function retryTelegram<T>(
  operation: () => Promise<T>,
  options: {
    refresh?: () => Promise<void>;
    sleep?: (milliseconds: number) => Promise<void>;
    retries?: number;
  } = {},
): Promise<T> {
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const retries = options.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= retries) throw error;
      if (error instanceof FloodDelay) {
        await sleep(error.seconds * 1000);
      } else if (error instanceof ExpiredReference && options.refresh) {
        await options.refresh();
      } else {
        throw error;
      }
    }
  }
}
