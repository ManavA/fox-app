#include "TestShell.h"
#include <mach/mach.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

int shell_start(int *fd) {
  struct winsize size = {.ws_col = 80, .ws_row = 24};
  int pid = forkpty(fd, NULL, NULL, &size);
  if (pid == 0) {
    char *argv[] = {"sh", "-i", NULL};
    char *env[] = {"TERM=xterm-256color", "PS1=$ ", "PATH=/usr/bin:/bin", NULL};
    execve("/bin/sh", argv, env);
    _exit(127);
  }
  return pid;
}
int shell_read(int fd, uint8_t *out, size_t cap) {
  struct pollfd p = {.fd = fd, .events = POLLIN};
  return poll(&p, 1, 2000) > 0 ? (int)read(fd, out, cap) : -1;
}
void shell_stop(int pid, int fd) {
  close(fd);
  if (pid > 0) {
    kill(pid, SIGKILL);
    waitpid(pid, NULL, 0);
  }
}
uint64_t footprint(void) {
  task_vm_info_data_t vm = {0};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm, &count) !=
      KERN_SUCCESS)
    return 0;
  return vm.phys_footprint;
}

int echo_pty(int *master, int *slave) {
  struct winsize size = {.ws_col = 80, .ws_row = 24};
  struct termios mode;
  if (openpty(master, slave, NULL, NULL, &size) != 0)
    return -1;
  if (tcgetattr(*slave, &mode) == 0) {
    cfmakeraw(&mode);
    mode.c_cc[VMIN] = 0;
    mode.c_cc[VTIME] = 0;
    if (tcsetattr(*slave, TCSANOW, &mode) == 0)
      return 0;
  }
  close(*master);
  close(*slave);
  return -1;
}
