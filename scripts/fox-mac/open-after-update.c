// Beta 5 installs with Squirrel, which then runs Squirrel.framework/Resources/ShipIt from the new
// app with "___launch___" and the app's path to open it.
#include <CoreServices/CoreServices.h>
#include <string.h>

int main(int argc, char *argv[]) {
  if (argc != 3 || strcmp(argv[1], "___launch___") != 0) return 1;
  CFURLRef app = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)argv[2], strlen(argv[2]), true);
  return app && LSOpenCFURLRef(app, NULL) == noErr ? 0 : 1;
}
