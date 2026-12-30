#include <stddef.h>
#include <stdint.h>
int shell_start(int *fd);
int shell_read(int fd, uint8_t *out, size_t cap);
void shell_stop(int pid, int fd);
uint64_t footprint(void);
int echo_pty(int *master, int *slave);
