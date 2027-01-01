#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    char executable[PATH_MAX];
    uint32_t size = sizeof(executable);
    if (_NSGetExecutablePath(executable, &size) != 0) {
        fputs("Fox could not find its command.\n", stderr);
        return 127;
    }

    char *directory = realpath(executable, NULL);
    if (!directory) {
        perror("Fox command");
        return 127;
    }
    for (int level = 0; level < 2; ++level) {
        char *slash = strrchr(directory, '/');
        if (!slash || slash == directory) {
            fputs("Fox could not find its engine folder.\n", stderr);
            return 127;
        }
        *slash = '\0';
    }
    char *node = NULL;
    char *entry = NULL;
    if (asprintf(&node, "%s/bin/node", directory) < 0 ||
        asprintf(&entry, "%s/server/bin.mjs", directory) < 0) {
        fputs("Fox could not find its engine.\n", stderr);
        return 127;
    }

    char **args = calloc((size_t)argc + 2, sizeof(*args));
    if (!args) {
        perror("Fox command");
        return 127;
    }
    args[0] = node;
    args[1] = entry;
    for (int i = 1; i < argc; ++i) args[i + 1] = argv[i];
    execv(node, args);
    perror("Fox engine");
    return 127;
}
