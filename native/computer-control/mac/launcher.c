// The app that holds the two macOS permissions during a test. Everything it starts uses them,
// so rebuilding the helper does not ask the owner again. It runs one fixed script and quits.
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

int main(void) {
  char path[PATH_MAX], real[PATH_MAX];
  uint32_t size = sizeof(path);
  if (_NSGetExecutablePath(path, &size) != 0 || !realpath(path, real)) return 1;
  // <folder>/Fox Computer Test.app/Contents/MacOS/launcher
  char *folder = real;
  for (int up = 0; up < 4; up++) folder = dirname(folder);
  if (chdir(folder) != 0) return 1;
  char *args[] = {"/usr/bin/python3", "drive.py", NULL};
  pid_t child;
  int status = 1;
  if (posix_spawn(&child, args[0], NULL, NULL, args, environ) != 0) return 1;
  waitpid(child, &status, 0);
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
