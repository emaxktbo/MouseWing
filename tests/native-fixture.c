// Compile separately from the application. Exercise the real IPC protocol
// and matcher without inspecting a live desktop or dispatching input.
#include "../native/lookup.h"

int main(void) {
    if (getenv("MOUSEWING_API_KEY") || !read_query())
        return 1;
    const char *items[] = {"Search", "搜索", "save", "SAVE", "Other"};
    int roles[] = {EDIT, BUTTON, BUTTON, BUTTON, LINK};
    for (int i = 0; i < 5; i++) {
        visits++;
        int index = match(roles[i], items[i]);
        if (index >= 0)
            record_hit(9000001, 71, 20, 80 + i * 80, 310, 36, roles[i], index);
    }
    return report();
}
