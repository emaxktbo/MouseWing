// X11 + AT-SPI2. Resolve the desktop libraries at runtime, so the rest of
// MouseWing still runs on systems without an accessibility bus.
#include "lookup.h"
#include <dlfcn.h>

typedef unsigned long Window;
typedef struct {
    int x, y, w, h;
} Rect;
typedef void *Obj;
static Obj display, frame;
static Window root, client, container;
static unsigned long pid;
static Rect area;
#define X11_API(F)                                                                                     \
    F(Obj, XOpenDisplay, (const char *))                                                               \
    F(Window, XDefaultRootWindow, (Obj))                                                               \
    F(Window, XInternAtom, (Obj, const char *, int))                                                   \
    F(int, XGetWindowProperty,                                                                         \
      (Obj, Window, Window, long, long, int, Window, Window *, int *, unsigned long *,                 \
       unsigned long *, unsigned char **))                                                             \
    F(int, XTranslateCoordinates, (Obj, Window, Window, int, int, int *, int *, Window *))             \
    F(int, XGetGeometry,                                                                               \
      (Obj, Window, Window *, int *, int *, unsigned *, unsigned *, unsigned *, unsigned *))           \
    F(int, XQueryTree, (Obj, Window, Window *, Window *, Window **, unsigned *))
#define SPI_API(F)                                                                                     \
    F(int, atspi_init, (void))                                                                         \
    F(Obj, atspi_get_desktop, (int))                                                                   \
    F(void, atspi_set_timeout, (int, int))                                                             \
    F(unsigned, atspi_accessible_get_process_id, (Obj, Obj *))                                         \
    F(int, atspi_accessible_get_child_count, (Obj, Obj *))                                             \
    F(Obj, atspi_accessible_get_child_at_index, (Obj, int, Obj *))                                     \
    F(char *, atspi_accessible_get_role_name, (Obj, Obj *))                                            \
    F(char *, atspi_accessible_get_name, (Obj, Obj *))                                                 \
    F(Obj, atspi_accessible_get_state_set, (Obj))                                                      \
    F(int, atspi_state_set_contains, (Obj, int))                                                       \
    F(Obj, atspi_accessible_get_component_iface, (Obj))                                                \
    F(Rect *, atspi_component_get_extents, (Obj, int, Obj *))                                          \
    F(Obj, atspi_component_get_accessible_at_point, (Obj, int, int, int, Obj *))
#define DECLARE(ret, name, args) static ret(*name) args;
X11_API(DECLARE)
SPI_API(DECLARE)
static bool load(void) {
    Obj lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_LOCAL);
    if (!lib)
        return false;
#define LOAD(ret, name, args)                                                                          \
    if (!(name = dlsym(lib, #name)))                                                                   \
        return false;
    X11_API(LOAD)
    lib = dlopen("libatspi.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!lib)
        return false;
    SPI_API(LOAD)
    return true;
}
static Window *property(Window w, const char *name, unsigned long *n) {
    Window type, atom = XInternAtom(display, name, 1);
    int format;
    unsigned long after;
    unsigned char *bytes = NULL;
    if (!atom ||
        XGetWindowProperty(display, w, atom, 0, 4096, 0, 0, &type, &format, n, &after, &bytes) ||
        format != 32 || !*n || after)
        return NULL;
    return (Window *)bytes;
}
static bool topClient(void) {
    display = XOpenDisplay(NULL);
    if (!display)
        return false;
    root = XDefaultRootWindow(display);
    unsigned long n = 0;
    Window *stack = property(root, "_NET_CLIENT_LIST_STACKING", &n);
    if (!stack)
        return false;
    Window typeNormal = XInternAtom(display, "_NET_WM_WINDOW_TYPE_NORMAL", 0);
    Window dialog = XInternAtom(display, "_NET_WM_WINDOW_TYPE_DIALOG", 0);
    while (n) {
        Window w = stack[--n];
        unsigned long len;
        Window *type = property(w, "_NET_WM_WINDOW_TYPE", &len);
        if (type && *type != typeNormal && *type != dialog)
            continue;
        Window *state = property(w, "WM_STATE", &len), *id = property(w, "_NET_WM_PID", &len);
        if (!state || *state != 1 || !id || !*id || *id == (Window)owner)
            continue;
        int a, b;
        unsigned width, height, border, depth;
        Window ignored;
        if (!XGetGeometry(display, w, &ignored, &a, &b, &width, &height, &border, &depth) ||
            !XTranslateCoordinates(display, w, root, 0, 0, &area.x, &area.y, &ignored))
            return false;
        area.w = width;
        area.h = height;
        pid = *id;
        client = w;
        for (int i = 0; i < 12; i++) {
            Window parent, *children;
            unsigned count;
            if (!XQueryTree(display, w, &ignored, &parent, &children, &count))
                return false;
            if (parent == root) {
                container = w;
                return true;
            }
            w = parent;
        }
        break;
    }
    return false;
}
static int roleFor(const char *role) {
    if (!role)
        return ANY;
    if (!strcmp(role, "push button") || !strcmp(role, "button") || !strcmp(role, "toggle button"))
        return BUTTON;
    if (!strcmp(role, "entry") || !strcmp(role, "text") || !strcmp(role, "combo box"))
        return EDIT;
    if (!strcmp(role, "check box"))
        return CHECK;
    if (!strcmp(role, "page tab"))
        return TAB;
    if (!strcmp(role, "link"))
        return LINK;
    return ANY;
}
static Rect *bounds(Obj node) {
    Obj c = atspi_accessible_get_component_iface(node);
    return c ? atspi_component_get_extents(c, 0, NULL) : NULL;
}
static bool atPoint(Obj node, int x, int y) {
    int a, b;
    Window top;
    if (!XTranslateCoordinates(display, root, root, x, y, &a, &b, &top) || top != container)
        return false;
    Obj current = frame;
    for (int i = 0; current && i < 36; i++) {
        if (current == node)
            return true;
        Obj c = atspi_accessible_get_component_iface(current);
        if (!c)
            return false;
        Obj next = atspi_component_get_accessible_at_point(c, x, y, 0, NULL);
        if (next == current)
            return false;
        current = next;
    }
    return false;
}
static void walk(Obj node, int depth) {
    if (!node || depth > 36 || ++visits > 1200) {
        incomplete = true;
        return;
    }
    int role = roleFor(atspi_accessible_get_role_name(node, NULL));
    if (role && (!wanted || role == wanted)) {
        Obj states = atspi_accessible_get_state_set(node);
        // ATSPI_STATE_ENABLED, SHOWING, VISIBLE.
        if (states && atspi_state_set_contains(states, 8) && atspi_state_set_contains(states, 25) &&
            atspi_state_set_contains(states, 30) &&
            // ATSPI_STATE_EDITABLE, FOCUSED. Do not read the field value.
            (!focusedOnly || (atspi_state_set_contains(states, 7) &&
                              atspi_state_set_contains(states, 12)))) {
            int index = match(role, atspi_accessible_get_name(node, NULL));
            if (index >= 0) {
                Rect *r = bounds(node);
                if (r && r->w > 0 && r->h > 0 && r->x >= 0 && r->y >= 0 &&
                    atPoint(node, r->x + r->w / 2, r->y + r->h / 2))
                    record_hit(pid, client, r->x, r->y, r->w, r->h, role, index);
            }
        }
    }
    int n = atspi_accessible_get_child_count(node, NULL);
    if (n < 0 || n > 1200) {
        incomplete = true;
        return;
    }
    for (int i = 0; i < n && !incomplete && hits < 2; i++)
        walk(atspi_accessible_get_child_at_index(node, i, NULL), depth + 1);
}
int main(void) {
    if (!read_query() || !load() || !topClient() || atspi_init() != 0)
        return 1;
    if (focusedOnly) {
        unsigned long count;
        Window *active = property(root, "_NET_ACTIVE_WINDOW", &count);
        if (!active || *active != client)
            return 1;
    }
    atspi_set_timeout(100, 150);
    Obj desktop = atspi_get_desktop(0);
    if (!desktop)
        return 1;
    int n = atspi_accessible_get_child_count(desktop, NULL);
    for (int i = 0; i < n && i < 256; i++) {
        Obj app = atspi_accessible_get_child_at_index(desktop, i, NULL);
        if (!app || atspi_accessible_get_process_id(app, NULL) != pid)
            continue;
        int windows = atspi_accessible_get_child_count(app, NULL);
        if (windows > 128)
            return 1;
        for (int j = 0; j < windows; j++) {
            Obj w = atspi_accessible_get_child_at_index(app, j, NULL);
            Rect *r = w ? bounds(w) : NULL;
            if (!r || labs((long)r->x - area.x) > 48 || labs((long)r->y - area.y) > 64 ||
                labs((long)r->w - area.w) > 96 || labs((long)r->h - area.h) > 128)
                continue;
            if (frame)
                return 1;
            frame = w;
        }
    }
    if (frame)
        walk(frame, 0);
    return report();
}
