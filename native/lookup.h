// A single short-lived request over stdin. Never print UI text, read field
// values, or perform input. Each OS adapter validates the hit before returning.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <ctype.h>

enum Role { ANY, BUTTON, EDIT, LINK, CHECK, TAB };
static int owner, wanted, focusedOnly;
static char labels[8][384];
static int count, hits, visits;
static bool incomplete;
static struct Match {
    unsigned long pid;
    uint64_t window;
    int x, y, width, height, role, index;
} found;

static bool read_query(void) {
    char header[64];
    if (!fgets(header, sizeof(header), stdin))
        return false;
    // Cold launch only. All adapters call this before touching UI services.
    if (strcmp(header, "warm\n") == 0) {
        puts("READY");
        exit(0);
    }
    if (sscanf(header, "%d %d %d %d", &owner, &wanted, &count, &focusedOnly) < 3 ||
        (focusedOnly && wanted != EDIT) || owner <= 0 || wanted < ANY ||
        wanted > TAB || count < 1 || count > 8)
        return false;
    for (int i = 0; i < count; i++) {
        if (!fgets(labels[i], sizeof(labels[i]), stdin))
            return false;
        labels[i][strcspn(labels[i], "\r\n")] = 0;
        if (!*labels[i])
            return false;
    }
    return true;
}
static int match(int role, const char *name) {
    if (!role || (wanted && wanted != role) || !name || !*name)
        return -1;
    while (isspace((unsigned char)*name))
        name++;
    size_t n = strlen(name);
    while (n && isspace((unsigned char)name[n - 1]))
        n--;
    for (int i = 0; i < count; i++) {
        if (n != strlen(labels[i]))
            continue;
        size_t j = 0;
        while (j < n && tolower((unsigned char)labels[i][j]) == tolower((unsigned char)name[j]))
            j++;
        if (j == n)
            return i;
    }
    return -1;
}
static void record_hit(unsigned long pid, uint64_t window, int x, int y, int w, int h, int role,
                       int index) {
    if (w < 3 || h < 3 || w > 32768 || h > 32768 || x < -100000 || x > 100000 || y < -100000 ||
        y > 100000)
        return;
    hits++;
    found = (struct Match){pid, window, x, y, w, h, role, index};
}
static int report(void) {
    if (hits > 1)
        puts("MANY");
    else if (incomplete)
        puts("SKIP");
    else if (!hits)
        puts("MISS");
    else {
        // Legacy helpers must never satisfy a post-click focus check.
        if (focusedOnly)
            fputs("FOCUSED ", stdout);
        printf("OK %lu %llu %d %d %d %d %d %d\n", found.pid, (unsigned long long)found.window, found.x,
               found.y, found.width, found.height, found.role, found.index);
    }
    return 0;
}
