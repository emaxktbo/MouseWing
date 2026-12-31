#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#define COBJMACROS
#define INITGUID
#include <windows.h>
#include <ole2.h>
#include <uiautomation.h>
#include "lookup.h"

static int roleFor(int type) {
    switch (type) {
    case UIA_ButtonControlTypeId:
    case UIA_SplitButtonControlTypeId:
        return BUTTON;
    case UIA_EditControlTypeId:
    case UIA_ComboBoxControlTypeId:
        return EDIT;
    case UIA_HyperlinkControlTypeId:
        return LINK;
    case UIA_CheckBoxControlTypeId:
        return CHECK;
    case UIA_TabItemControlTypeId:
        return TAB;
    default:
        return ANY;
    }
}
static bool atPoint(IUIAutomation *ui, IUIAutomationElement *target, HWND window, POINT point) {
    if (GetAncestor(WindowFromPoint(point), GA_ROOT) != window)
        return false;
    IUIAutomationElement *hit = NULL;
    IUIAutomationTreeWalker *walker = NULL;
    if (FAILED(IUIAutomation_ElementFromPoint(ui, point, &hit)) || !hit)
        return false;
    IUIAutomation_get_ControlViewWalker(ui, &walker);
    BOOL equal = FALSE;
    for (int i = 0; i < 6 && hit; i++) {
        if (FAILED(IUIAutomation_CompareElements(ui, target, hit, &equal)) || equal || !walker)
            break;
        IUIAutomationElement *parent = NULL;
        IUIAutomationTreeWalker_GetParentElement(walker, hit, &parent);
        IUIAutomationElement_Release(hit);
        hit = parent;
    }
    if (hit)
        IUIAutomationElement_Release(hit);
    if (walker)
        IUIAutomationTreeWalker_Release(walker);
    return equal;
}
static void inspect(IUIAutomation *ui, HWND window, DWORD pid, IUIAutomationElement *e) {
    BOOL enabled, hidden, secure;
    int type;
    if (FAILED(IUIAutomationElement_get_CurrentControlType(e, &type)))
        return;
    int role = roleFor(type);
    if (!role || (wanted && role != wanted))
        return;
    if (FAILED(IUIAutomationElement_get_CurrentIsPassword(e, &secure)) || secure ||
        FAILED(IUIAutomationElement_get_CurrentIsEnabled(e, &enabled)) || !enabled ||
        FAILED(IUIAutomationElement_get_CurrentIsOffscreen(e, &hidden)) || hidden)
        return;
    if (focusedOnly) {
        BOOL focused = FALSE;
        if (GetForegroundWindow() != window ||
            FAILED(IUIAutomationElement_get_CurrentHasKeyboardFocus(e, &focused)) || !focused)
            return;
        VARIANT readOnly;
        VariantInit(&readOnly);
        bool writable = SUCCEEDED(IUIAutomationElement_GetCurrentPropertyValue(
                            e, UIA_ValueIsReadOnlyPropertyId, &readOnly)) &&
                        V_VT(&readOnly) == VT_BOOL && V_BOOL(&readOnly) == VARIANT_FALSE;
        VariantClear(&readOnly);
        if (!writable)
            return;
    }
    BSTR name = NULL;
    if (FAILED(IUIAutomationElement_get_CurrentName(e, &name)) || !name)
        return;
    char text[384];
    int index = WideCharToMultiByte(CP_UTF8, 0, name, -1, text, sizeof(text), NULL, NULL)
                    ? match(role, text)
                    : -1;
    SysFreeString(name);
    RECT r;
    if (index < 0 || FAILED(IUIAutomationElement_get_CurrentBoundingRectangle(e, &r)))
        return;
    POINT center = {r.left + (r.right - r.left) / 2, r.top + (r.bottom - r.top) / 2};
    if (atPoint(ui, e, window, center))
        record_hit(pid, (uintptr_t)window, r.left, r.top, r.right - r.left, r.bottom - r.top, role,
                   index);
}
static void lookup(IUIAutomation *ui, HWND window, DWORD pid) {
    IUIAutomationElement *root = NULL;
    if (FAILED(IUIAutomation_ElementFromHandle(ui, window, &root)) || !root)
        return;
    // One provider-side search, restricted to requested labels on this window.
    IUIAutomationCondition *cond = NULL;
    for (int i = 0; i < count; i++) {
        WCHAR text[384];
        if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, labels[i], -1, text, 384))
            return;
        VARIANT val;
        VariantInit(&val);
        V_VT(&val) = VT_BSTR;
        V_BSTR(&val) = SysAllocString(text);
        IUIAutomationCondition *part = NULL, *both = NULL;
        HRESULT hr = IUIAutomation_CreatePropertyConditionEx(ui, UIA_NamePropertyId, val,
                                                             PropertyConditionFlags_IgnoreCase, &part);
        VariantClear(&val);
        if (FAILED(hr) || !part)
            return;
        if (!cond) {
            cond = part;
            continue;
        }
        if (FAILED(IUIAutomation_CreateOrCondition(ui, cond, part, &both)))
            return;
        IUIAutomationCondition_Release(cond);
        IUIAutomationCondition_Release(part);
        cond = both;
    }
    IUIAutomationElementArray *array = NULL;
    if (SUCCEEDED(IUIAutomationElement_FindAll(root, TreeScope_Descendants, cond, &array)) && array) {
        int length = 0;
        IUIAutomationElementArray_get_Length(array, &length);
        if (length > 1200)
            incomplete = true;
        for (visits = 0; visits < length && !incomplete && hits < 2; visits++) {
            IUIAutomationElement *e = NULL;
            if (FAILED(IUIAutomationElementArray_GetElement(array, visits, &e)) || !e) {
                incomplete = true;
                break;
            }
            inspect(ui, window, pid, e);
            IUIAutomationElement_Release(e);
        }
        IUIAutomationElementArray_Release(array);
    }
    IUIAutomationCondition_Release(cond);
    IUIAutomationElement_Release(root);
}
int main(void) {
    if (!read_query())
        return 1;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (FAILED(CoInitializeEx(NULL, COINIT_MULTITHREADED)))
        return 1;
    IUIAutomation *ui = NULL;
    if (FAILED(CoCreateInstance(&CLSID_CUIAutomation, NULL, CLSCTX_INPROC_SERVER, &IID_IUIAutomation,
                                (void **)&ui)))
        return 1;
    for (HWND w = GetTopWindow(NULL); w; w = GetWindow(w, GW_HWNDNEXT)) {
        DWORD pid = 0;
        GetWindowThreadProcessId(w, &pid);
        if (!pid || pid == (DWORD)owner || !IsWindowVisible(w) || IsIconic(w) ||
            (GetWindowLongPtrW(w, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) || w == GetShellWindow())
            continue;
        RECT rect;
        if (!GetWindowRect(w, &rect) || IsRectEmpty(&rect))
            continue;
        lookup(ui, w, pid);
        break;
    }
    IUIAutomation_Release(ui);
    CoUninitialize();
    return report();
}
