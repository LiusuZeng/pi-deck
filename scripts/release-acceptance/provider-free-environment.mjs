import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

const SYSTEM_PATH = [
  path.dirname(process.execPath),
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(path.delimiter);

/**
 * Build the deliberately small environment for the offline provider-free
 * Electron fixture. It never reads or clones the caller environment.
 */
export function createProviderFreeEnvironment({
  evidence,
  privateRoot,
  controlFile,
  auditFile,
  headlessAuditFile,
}) {
  const directories = {
    home: path.join(privateRoot, "home"),
    config: path.join(privateRoot, "config"),
    cache: path.join(privateRoot, "cache"),
    data: path.join(privateRoot, "data"),
    tmp: path.join(privateRoot, "tmp"),
    userData: path.join(privateRoot, "user-data"),
  };

  for (const directory of [privateRoot, ...Object.values(directories)]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }

  return {
    directories,
    env: {
      PATH: SYSTEM_PATH,
      HOME: directories.home,
      XDG_CONFIG_HOME: directories.config,
      XDG_CACHE_HOME: directories.cache,
      XDG_DATA_HOME: directories.data,
      TMPDIR: directories.tmp,
      TMP: directories.tmp,
      TEMP: directories.tmp,
      LANG: "en_US.UTF-8",
      PD_SETUP_HOME: directories.userData,
      PD_ACCEPT_ROOT: evidence,
      PD_ACCEPT_ARCHIVE_CONTROL: controlFile,
      PD_ACCEPT_ARCHIVE_AUDIT: auditFile,
      PD_ACCEPT_HEADLESS_AUDIT: headlessAuditFile,
    },
  };
}
