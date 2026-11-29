import { readFile, readdir, readlink } from "node:fs/promises";

export function listenerInodes(table: string) {
  const found = new Set<string>();
  for (const line of table.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (!fields[1]?.endsWith(":0C80") || fields[3] !== "0A") continue;
    const inode = fields[9];
    if (!inode || !/^\d+$/.test(inode) || inode === "0")
      throw new Error("Invalid listener inode");
    found.add(inode);
  }
  return [...found];
}
function inaccessible(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM")
  );
}
export async function appListenerPid(onStage: (stage: string) => void) {
  onStage("app_socket_table");
  const tcp = await readFile("/proc/net/tcp", "utf8");
  let tcp6 = "";
  try {
    tcp6 = await readFile("/proc/net/tcp6", "utf8");
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error)) throw error;
    if (error.code !== "ENOENT") throw error;
  }
  const inodes = new Set([...listenerInodes(tcp), ...listenerInodes(tcp6)]);
  if (!inodes.size) throw new Error("App is not listening");
  onStage("app_socket_owner");
  const owners = new Set<string>();
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    let descriptors: string[];
    try {
      descriptors = await readdir("/proc/" + pid + "/fd");
    } catch (error) {
      if (inaccessible(error)) continue;
      throw error;
    }
    for (const fd of descriptors) {
      let target: string;
      try {
        target = await readlink("/proc/" + pid + "/fd/" + fd);
      } catch (error) {
        if (inaccessible(error)) continue;
        throw error;
      }
      const inode = target.match(/^socket:\[(\d+)\]$/)?.[1];
      if (inode && inodes.has(inode)) owners.add(pid);
    }
  }
  onStage("app_listener_identity");
  if (owners.size !== 1) throw new Error("Expected one app socket owner");
  const pid = [...owners][0];
  if (!pid) throw new Error("Missing app listener");
  return pid;
}
