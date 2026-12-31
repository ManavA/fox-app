#include <ghostty/vt.h>
typedef struct FoxVT FoxVT;
typedef struct {
  uint32_t fg, bg, underline;
  uint16_t flags;
  uint8_t width;
  bool linked, wrapped, input;
  size_t count;
  uint8_t text[128];
} FoxCell;
typedef struct {
  uint32_t background, cursor;
  int x, y, shape;
  bool blinking;
} FoxFrame;
FoxVT *ft_new(uint16_t cols, uint16_t rows);
void ft_free(FoxVT *);
GhosttyTerminal ft_terminal(FoxVT *);
FoxFrame ft_frame(FoxVT *);
bool ft_row(FoxVT *, int32_t *y);
bool ft_cell(FoxVT *, FoxCell *);
void ft_clean(FoxVT *);
size_t ft_link(FoxVT *, int x, int y, uint8_t *, size_t);
GhosttyTerminalScrollbar ft_scroll(FoxVT *, int delta);
bool ft_tracking(FoxVT *);
bool ft_alternate_screen(FoxVT *v);
bool ft_bracketed(FoxVT *);
size_t ft_key(FoxVT *, uint16_t code, int action, int mods, int consumed,
              uint32_t base, const uint8_t *text, size_t len, uint8_t *out,
              size_t cap);
size_t ft_mouse(FoxVT *, int action, int button, int mods, float x, float y,
                int w, int h, uint8_t *out, size_t cap);
typedef struct {
  int32_t col, row;
  uint32_t x, y, w, h, sx, sy, sw, sh, width, height;
  GhosttyImageLayer layer;
  GhosttyKittyImageFormat format;
  GhosttyString pixels;
} FoxImage;
bool ft_image(FoxVT *, FoxImage *);
GhosttyString ft_selection(FoxVT *, int cols, int start, int end, bool block);
bool ft_find(FoxVT *, GhosttyString, bool older, int cols, int *start, int *end);
size_t ft_find_status(FoxVT *, size_t *selected);
bool ft_primary_prompt(FoxVT *, int cols, int row);
bool ft_command_region(FoxVT *, int cols, int count, int clicked,
                       int *first_input, int *last_input, int *last_output);
