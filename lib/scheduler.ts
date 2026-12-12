import { ensureDb } from "./db";
import { ensureSchedulerLoop } from "./engine";

export function startScheduler(): void {
  const boot = (): void => {
    void ensureDb()
      .then(() => ensureSchedulerLoop())
      .catch(() => {
        setTimeout(boot, 15_000);
      });
  };
  boot();
}
