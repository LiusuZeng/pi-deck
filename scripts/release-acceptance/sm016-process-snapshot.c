/* Read-only macOS process metadata for SM-016 cleanup identity checks. */
#include <inttypes.h>
#include <libproc.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/proc_info.h>

int main(void) {
  int bytes = proc_listallpids(NULL, 0);
  if (bytes <= 0) return 1;
  int capacity = bytes + 4096;
  int *pids = calloc(1, (size_t)capacity);
  if (pids == NULL) return 1;
  int actual = proc_listallpids(pids, capacity);
  if (actual < 0 || actual > capacity) {
    free(pids);
    return 1;
  }
  for (int index = 0; index < actual / (int)sizeof(*pids); index += 1) {
    struct proc_bsdinfo info = {0};
    int pid = pids[index];
    if (pid <= 0 || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) continue;
    if (info.pbi_pid != (uint32_t)pid || info.pbi_start_tvusec >= 1000000) continue;
    uint64_t start_micros = info.pbi_start_tvsec * UINT64_C(1000000) + info.pbi_start_tvusec;
    printf("%u %u %u %" PRIu64 "\n", info.pbi_pid, info.pbi_ppid, info.pbi_pgid, start_micros);
  }
  free(pids);
  return ferror(stdout) ? 1 : 0;
}
