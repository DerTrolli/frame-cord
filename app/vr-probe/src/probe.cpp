// vr-probe: phase 0 probe for a Frame Cord SteamVR overlay on the Steam Frame.
//
// Registers as an overlay app, creates a dashboard overlay and a world overlay (1 m in front of the
// headset at start), fills both with a generated test image, logs every input event the runtime
// delivers (mouse, smooth scroll, keyboard, shown/hidden, quit) and measures what re-uploading the
// image at 30 fps costs. The image is submitted as a Vulkan texture (SetOverlayTexture): SetOverlayRaw
// failed with EVROverlayError 23 after ~9 s on the Steam Frame and took vrcompositor down, so it is
// not used at all. One VkImage per overlay is created once and re-uploaded through a persistent
// staging buffer only when the content changed.
//
//   vr-probe [--seconds N] [--log FILE]      (N defaults to 60; Quit or Ctrl+C ends it earlier)
// Exit codes: 0 ok, 2 bad option, 3 VR_Init failed, 4 overlay creation failed, 5 no usable Vulkan
// (loader/device/format), 6 uploads stopped after 10 consecutive SetOverlayTexture errors.
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>

#include "vrconnect.hpp"

#include <dlfcn.h>

#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <csignal>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <fstream>
#include <map>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using Clock = std::chrono::steady_clock;

namespace {

constexpr int W = 1280, H = 800;
constexpr int GRID = 80;
// KEYBOARD button, in image coordinates (origin top left)
constexpr int KB_X0 = 340, KB_X1 = 940, KB_Y0 = 280, KB_Y1 = 520;
constexpr int FPS = 30;
constexpr int MAX_CONSEC_ERRORS = 10;

volatile std::sig_atomic_t g_stop = 0;
void on_signal(int) { g_stop = 1; }

FILE *g_logfile = nullptr;
Clock::time_point g_t0;

double since_start() { return std::chrono::duration<double>(Clock::now() - g_t0).count(); }

void logf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void logf(const char *fmt, ...) {
    char msg[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof msg, fmt, ap);
    va_end(ap);
    char line[600];
    snprintf(line, sizeof line, "[%8.3f] %s\n", since_start(), msg);
    fputs(line, stdout);
    fflush(stdout);
    if (g_logfile) {
        fputs(line, g_logfile);
        fflush(g_logfile);
    }
}

// ---- test image ----------------------------------------------------------------------------

// 5x7 glyphs, one byte per row, bit 4 = leftmost column
struct Glyph {
    char c;
    unsigned char rows[7];
};
const Glyph GLYPHS[] = {
    {'K', {0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11}}, {'E', {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F}},
    {'Y', {0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04}}, {'B', {0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E}},
    {'O', {0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E}}, {'A', {0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11}},
    {'R', {0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11}}, {'D', {0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E}},
};

struct Image {
    std::vector<uint32_t> px = std::vector<uint32_t>(W * H);  // 0xAARRGGBB == BGRA bytes on little endian

    void fill(int x0, int y0, int x1, int y1, uint32_t c) {
        x0 = std::max(x0, 0);
        y0 = std::max(y0, 0);
        x1 = std::min(x1, W);
        y1 = std::min(y1, H);
        for (int y = y0; y < y1; y++)
            for (int x = x0; x < x1; x++) px[y * W + x] = c;
    }
    void text(const char *s, int x, int y, int scale, uint32_t c) {
        for (; *s; s++, x += 6 * scale)
            for (const Glyph &g : GLYPHS)
                if (g.c == *s)
                    for (int r = 0; r < 7; r++)
                        for (int col = 0; col < 5; col++)
                            if (g.rows[r] & (0x10 >> col)) fill(x + col * scale, y + r * scale, x + (col + 1) * scale, y + (r + 1) * scale, c);
    }
};

Image make_base() {
    Image im;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) {
            bool a = ((x / GRID) + (y / GRID)) & 1;
            im.px[y * W + x] = a ? 0xFF3C4350 : 0xFF2A2F3A;
        }
    for (int x = 0; x < W; x += GRID) im.fill(x, 0, x + 2, H, 0xFF8899AA);
    for (int y = 0; y < H; y += GRID) im.fill(0, y, W, y + 2, 0xFF8899AA);
    im.fill(0, 0, W, 6, 0xFF55CC55);  // top edge green, bottom edge red: makes a flipped image obvious
    im.fill(0, H - 6, W, H, 0xFF5555DD);
    im.fill(KB_X0, KB_Y0, KB_X1, KB_Y1, 0xFFB5651D);
    im.fill(KB_X0 + 8, KB_Y0 + 8, KB_X1 - 8, KB_Y1 - 8, 0xFFE8A33D);
    const int scale = 12, tw = 8 * 6 * scale - scale;
    im.text("KEYBOARD", KB_X0 + (KB_X1 - KB_X0 - tw) / 2, KB_Y0 + (KB_Y1 - KB_Y0 - 7 * scale) / 2, scale, 0xFF202020);
    return im;
}

bool in_keyboard(float x, float gl_y) {
    float y = H - gl_y;  // OpenVR mouse coordinates have their origin at the bottom left
    return x >= KB_X0 && x < KB_X1 && y >= KB_Y0 && y < KB_Y1;
}

// ---- /proc based CPU measurement -----------------------------------------------------------

// utime+stime of a process in clock ticks, or -1
long proc_ticks(const std::string &pid) {
    std::ifstream f("/proc/" + pid + "/stat");
    std::string s;
    if (!std::getline(f, s)) return -1;
    size_t p = s.rfind(')');
    if (p == std::string::npos) return -1;
    std::istringstream is(s.substr(p + 2));
    std::string tok;
    long ut = 0, st = 0;
    for (int i = 0; i < 13 && (is >> tok); i++) {  // tok 0 = state (field 3); utime is field 14, stime 15
        if (i == 11) ut = atol(tok.c_str());
        if (i == 12) st = atol(tok.c_str());
    }
    return ut + st;
}

std::string find_pid(const char *comm) {
    DIR *d = opendir("/proc");
    if (!d) return "";
    std::string found;
    while (dirent *e = readdir(d)) {
        if (e->d_name[0] < '0' || e->d_name[0] > '9') continue;
        std::ifstream f(std::string("/proc/") + e->d_name + "/comm");
        std::string c;
        if (std::getline(f, c) && c == comm) {
            found = e->d_name;
            break;
        }
    }
    closedir(d);
    return found;
}


// ---- Vulkan (loaded with dlopen so that the probe needs no libvulkan at build time) --------

#define VK_FNS(X)                                                                                                       \
    X(vkDestroyInstance) X(vkEnumeratePhysicalDevices) X(vkGetPhysicalDeviceProperties)                                 \
    X(vkGetPhysicalDeviceQueueFamilyProperties) X(vkGetPhysicalDeviceMemoryProperties)                                  \
    X(vkGetPhysicalDeviceFormatProperties) X(vkCreateDevice) X(vkDestroyDevice) X(vkGetDeviceQueue)                     \
    X(vkCreateImage) X(vkDestroyImage) X(vkGetImageMemoryRequirements) X(vkAllocateMemory) X(vkFreeMemory)              \
    X(vkBindImageMemory) X(vkCreateBuffer) X(vkDestroyBuffer) X(vkGetBufferMemoryRequirements) X(vkBindBufferMemory)    \
    X(vkMapMemory) X(vkUnmapMemory) X(vkCreateCommandPool) X(vkDestroyCommandPool) X(vkAllocateCommandBuffers)          \
    X(vkBeginCommandBuffer) X(vkEndCommandBuffer) X(vkCmdPipelineBarrier) X(vkCmdCopyBufferToImage) X(vkQueueSubmit)    \
    X(vkCreateFence) X(vkDestroyFence) X(vkWaitForFences) X(vkResetFences) X(vkDeviceWaitIdle)
#define VK_DECL(n) PFN_##n n = nullptr;
VK_FNS(VK_DECL)
#undef VK_DECL
PFN_vkGetInstanceProcAddr vkGetInstanceProcAddr = nullptr;
PFN_vkCreateInstance vkCreateInstance = nullptr;

struct Upload {  // everything one overlay needs; all created once
    const char *name = "";
    vr::VROverlayHandle_t h = vr::k_ulOverlayHandleInvalid;
    VkImage image = VK_NULL_HANDLE;
    VkDeviceMemory image_mem = VK_NULL_HANDLE;
    VkBuffer staging = VK_NULL_HANDLE;
    VkDeviceMemory staging_mem = VK_NULL_HANDLE;
    void *mapped = nullptr;
    VkCommandBuffer cmd = VK_NULL_HANDLE;
    VkFence fence = VK_NULL_HANDLE;
    VkImageLayout layout = VK_IMAGE_LAYOUT_UNDEFINED;
    long last_key = -1;
    bool has_texture = false;
};

struct Gpu {
    void *lib = nullptr;
    VkInstance inst = VK_NULL_HANDLE;
    VkPhysicalDevice phys = VK_NULL_HANDLE;
    VkDevice dev = VK_NULL_HANDLE;
    VkQueue queue = VK_NULL_HANDLE;
    uint32_t family = 0;
    VkCommandPool pool = VK_NULL_HANDLE;
    VkFormat format = VK_FORMAT_UNDEFINED;
    VkPhysicalDeviceMemoryProperties mem = {};
    std::string device_name;
    Upload up[2];

    ~Gpu() { destroy(); }

    void destroy() {
        if (dev) {
            vkDeviceWaitIdle(dev);
            for (Upload &u : up) {
                if (u.fence) vkDestroyFence(dev, u.fence, nullptr);
                if (u.mapped) vkUnmapMemory(dev, u.staging_mem);
                if (u.staging) vkDestroyBuffer(dev, u.staging, nullptr);
                if (u.staging_mem) vkFreeMemory(dev, u.staging_mem, nullptr);
                if (u.image) vkDestroyImage(dev, u.image, nullptr);
                if (u.image_mem) vkFreeMemory(dev, u.image_mem, nullptr);
                u = Upload();
            }
            if (pool) vkDestroyCommandPool(dev, pool, nullptr);
            vkDestroyDevice(dev, nullptr);
            dev = VK_NULL_HANDLE;
            pool = VK_NULL_HANDLE;
        }
        if (inst) vkDestroyInstance(inst, nullptr);
        inst = VK_NULL_HANDLE;
        if (lib) dlclose(lib);
        lib = nullptr;
    }

    uint32_t find_mem(uint32_t bits, VkMemoryPropertyFlags want) const {
        for (uint32_t i = 0; i < mem.memoryTypeCount; i++)
            if ((bits & (1u << i)) && (mem.memoryTypes[i].propertyFlags & want) == want) return i;
        return UINT32_MAX;
    }
};

std::vector<std::string> split_words(const std::string &s) {
    std::vector<std::string> out;
    std::istringstream is(s);
    std::string w;
    while (is >> w) out.push_back(w);
    return out;
}

// "ext1 ext2" strings from IVRCompositor::GetVulkan*ExtensionsRequired
template <class F>
std::vector<std::string> required_exts(F call) {
    uint32_t n = call(nullptr, 0);
    if (n == 0) return {};
    std::string buf(n, '\0');
    call(&buf[0], n);
    buf.resize(strlen(buf.c_str()));
    return split_words(buf);
}

std::vector<const char *> cstrs(const std::vector<std::string> &v) {
    std::vector<const char *> o;
    for (const std::string &s : v) o.push_back(s.c_str());
    return o;
}

#define VK_CHECK(call)                                                                  \
    do {                                                                                \
        VkResult r_ = (call);                                                           \
        if (r_ != VK_SUCCESS) {                                                         \
            logf("Vulkan: %s failed with VkResult %d", #call, (int)r_);                 \
            return false;                                                               \
        }                                                                               \
    } while (0)

// Creates instance/device with the extensions the runtime asks for and the per-overlay resources.
bool init_vulkan(Gpu &g, vr::IVRSystem *sys, vr::IVRCompositor *comp) {
    g.lib = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!g.lib) {
        logf("Vulkan: cannot load libvulkan.so.1: %s", dlerror());
        return false;
    }
    vkGetInstanceProcAddr = (PFN_vkGetInstanceProcAddr)dlsym(g.lib, "vkGetInstanceProcAddr");
    if (!vkGetInstanceProcAddr) {
        logf("Vulkan: vkGetInstanceProcAddr missing");
        return false;
    }
    vkCreateInstance = (PFN_vkCreateInstance)vkGetInstanceProcAddr(nullptr, "vkCreateInstance");
    if (!vkCreateInstance) return false;

    std::vector<std::string> iext = required_exts([&](char *b, uint32_t n) { return comp->GetVulkanInstanceExtensionsRequired(b, n); });
    std::string joined;
    for (const std::string &e : iext) joined += (joined.empty() ? "" : " ") + e;
    logf("Vulkan instance extensions required by the runtime: %s", joined.empty() ? "(none)" : joined.c_str());
    std::vector<const char *> iext_c = cstrs(iext);

    VkApplicationInfo app = {VK_STRUCTURE_TYPE_APPLICATION_INFO};
    app.pApplicationName = "vr-probe";
    app.apiVersion = VK_API_VERSION_1_1;  // core dedicated allocation
    VkInstanceCreateInfo ici = {VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
    ici.pApplicationInfo = &app;
    ici.enabledExtensionCount = (uint32_t)iext_c.size();
    ici.ppEnabledExtensionNames = iext_c.data();
    VK_CHECK(vkCreateInstance(&ici, nullptr, &g.inst));
#define VK_LOAD_I(n)                                                         \
    n = (PFN_##n)vkGetInstanceProcAddr(g.inst, #n);                          \
    if (!n) {                                                                \
        logf("Vulkan: %s missing", #n);                                      \
        return false;                                                        \
    }
    VK_FNS(VK_LOAD_I)
#undef VK_LOAD_I

    uint32_t nd = 0;
    VK_CHECK(vkEnumeratePhysicalDevices(g.inst, &nd, nullptr));
    if (nd == 0) {
        logf("Vulkan: no physical device");
        return false;
    }
    std::vector<VkPhysicalDevice> devs(nd);
    VK_CHECK(vkEnumeratePhysicalDevices(g.inst, &nd, devs.data()));
    uint64_t want = 0;
    sys->GetOutputDevice(&want, vr::TextureType_Vulkan, (VkInstance_T *)g.inst);
    g.phys = devs[0];
    bool matched = false;
    for (VkPhysicalDevice d : devs)
        if (want && (uint64_t)(uintptr_t)d == want) {
            g.phys = d;
            matched = true;
        }
    logf("IVRSystem::GetOutputDevice(Vulkan) = %s", want ? (matched ? "matched a physical device" : "no match, using the first device") : "none, using the first device");
    VkPhysicalDeviceProperties pr;
    vkGetPhysicalDeviceProperties(g.phys, &pr);
    g.device_name = pr.deviceName;
    logf("Vulkan device: %s (API %u.%u.%u, driver 0x%x)", pr.deviceName, VK_API_VERSION_MAJOR(pr.apiVersion), VK_API_VERSION_MINOR(pr.apiVersion),
         VK_API_VERSION_PATCH(pr.apiVersion), pr.driverVersion);
    vkGetPhysicalDeviceMemoryProperties(g.phys, &g.mem);

    uint32_t nq = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(g.phys, &nq, nullptr);
    std::vector<VkQueueFamilyProperties> qf(nq);
    vkGetPhysicalDeviceQueueFamilyProperties(g.phys, &nq, qf.data());
    uint32_t fam = UINT32_MAX;
    for (uint32_t i = 0; i < nq; i++)
        if (qf[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) {
            fam = i;
            break;
        }
    if (fam == UINT32_MAX) {
        logf("Vulkan: no graphics queue family");
        return false;
    }
    g.family = fam;

    // BGRA matches the 0xAARRGGBB test image byte for byte; RGBA is the fallback (with a swizzle)
    const VkFormatFeatureFlags need = VK_FORMAT_FEATURE_TRANSFER_DST_BIT | VK_FORMAT_FEATURE_TRANSFER_SRC_BIT | VK_FORMAT_FEATURE_SAMPLED_IMAGE_BIT;
    for (VkFormat f : {VK_FORMAT_B8G8R8A8_UNORM, VK_FORMAT_R8G8B8A8_UNORM}) {
        VkFormatProperties fp;
        vkGetPhysicalDeviceFormatProperties(g.phys, f, &fp);
        if ((fp.optimalTilingFeatures & need) == need) {
            g.format = f;
            break;
        }
    }
    if (g.format == VK_FORMAT_UNDEFINED) {
        logf("Vulkan: neither B8G8R8A8_UNORM nor R8G8B8A8_UNORM supports transfer+sampled with optimal tiling");
        return false;
    }
    logf("Vulkan image format: %s (VkFormat %d), optimal tiling, TRANSFER_DST|SAMPLED|TRANSFER_SRC, %dx%d", g.format == VK_FORMAT_B8G8R8A8_UNORM ? "B8G8R8A8_UNORM" : "R8G8B8A8_UNORM",
         (int)g.format, W, H);

    std::vector<std::string> dext = required_exts([&](char *b, uint32_t n) { return comp->GetVulkanDeviceExtensionsRequired((VkPhysicalDevice_T *)g.phys, b, n); });
    joined.clear();
    for (const std::string &e : dext) joined += (joined.empty() ? "" : " ") + e;
    logf("Vulkan device extensions required by the runtime: %s", joined.empty() ? "(none)" : joined.c_str());
    std::vector<const char *> dext_c = cstrs(dext);
    float prio = 1.0f;
    VkDeviceQueueCreateInfo qci = {VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
    qci.queueFamilyIndex = fam;
    qci.queueCount = 1;
    qci.pQueuePriorities = &prio;
    VkDeviceCreateInfo dci = {VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;
    dci.enabledExtensionCount = (uint32_t)dext_c.size();
    dci.ppEnabledExtensionNames = dext_c.data();
    VK_CHECK(vkCreateDevice(g.phys, &dci, nullptr, &g.dev));
    vkGetDeviceQueue(g.dev, fam, 0, &g.queue);

    VkCommandPoolCreateInfo pci = {VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    pci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    pci.queueFamilyIndex = fam;
    VK_CHECK(vkCreateCommandPool(g.dev, &pci, nullptr, &g.pool));

    const VkDeviceSize bytes = (VkDeviceSize)W * H * 4;
    for (Upload &u : g.up) {
        VkImageCreateInfo ii = {VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
        ii.imageType = VK_IMAGE_TYPE_2D;
        ii.format = g.format;
        ii.extent = {(uint32_t)W, (uint32_t)H, 1};
        ii.mipLevels = 1;
        ii.arrayLayers = 1;
        ii.samples = VK_SAMPLE_COUNT_1_BIT;
        ii.tiling = VK_IMAGE_TILING_OPTIMAL;
        ii.usage = VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
        ii.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
        VK_CHECK(vkCreateImage(g.dev, &ii, nullptr, &u.image));
        VkMemoryRequirements mr;
        vkGetImageMemoryRequirements(g.dev, u.image, &mr);
        VkMemoryDedicatedAllocateInfo ded = {VK_STRUCTURE_TYPE_MEMORY_DEDICATED_ALLOCATE_INFO};
        ded.image = u.image;
        VkMemoryAllocateInfo ai = {VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
        ai.pNext = &ded;
        ai.allocationSize = mr.size;
        ai.memoryTypeIndex = g.find_mem(mr.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
        if (ai.memoryTypeIndex == UINT32_MAX) ai.memoryTypeIndex = g.find_mem(mr.memoryTypeBits, 0);
        if (ai.memoryTypeIndex == UINT32_MAX) {
            logf("Vulkan: no memory type for the overlay image");
            return false;
        }
        VK_CHECK(vkAllocateMemory(g.dev, &ai, nullptr, &u.image_mem));
        VK_CHECK(vkBindImageMemory(g.dev, u.image, u.image_mem, 0));

        VkBufferCreateInfo bi = {VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
        bi.size = bytes;
        bi.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
        bi.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
        VK_CHECK(vkCreateBuffer(g.dev, &bi, nullptr, &u.staging));
        vkGetBufferMemoryRequirements(g.dev, u.staging, &mr);
        VkMemoryAllocateInfo sa = {VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
        sa.allocationSize = mr.size;
        sa.memoryTypeIndex = g.find_mem(mr.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
        if (sa.memoryTypeIndex == UINT32_MAX) {
            logf("Vulkan: no host visible+coherent memory type for the staging buffer");
            return false;
        }
        VK_CHECK(vkAllocateMemory(g.dev, &sa, nullptr, &u.staging_mem));
        VK_CHECK(vkBindBufferMemory(g.dev, u.staging, u.staging_mem, 0));
        VK_CHECK(vkMapMemory(g.dev, u.staging_mem, 0, VK_WHOLE_SIZE, 0, &u.mapped));

        VkCommandBufferAllocateInfo cai = {VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
        cai.commandPool = g.pool;
        cai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
        cai.commandBufferCount = 1;
        VK_CHECK(vkAllocateCommandBuffers(g.dev, &cai, &u.cmd));
        VkFenceCreateInfo fi = {VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
        VK_CHECK(vkCreateFence(g.dev, &fi, nullptr, &u.fence));
    }
    return true;
}

// Copies the staging buffer into the overlay image and leaves it in TRANSFER_SRC_OPTIMAL (what
// OpenVR expects). Returns after the GPU is done, so the staging buffer can be written again.
bool gpu_copy(Gpu &g, Upload &u) {
    VkCommandBufferBeginInfo bi = {VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    VK_CHECK(vkBeginCommandBuffer(u.cmd, &bi));
    VkImageMemoryBarrier b = {VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
    b.srcQueueFamilyIndex = b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    b.image = u.image;
    b.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
    b.oldLayout = u.layout;
    b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    b.srcAccessMask = u.layout == VK_IMAGE_LAYOUT_UNDEFINED ? 0 : VK_ACCESS_TRANSFER_READ_BIT;
    b.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    vkCmdPipelineBarrier(u.cmd, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0, nullptr, 1, &b);
    VkBufferImageCopy cp = {};
    cp.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    cp.imageExtent = {(uint32_t)W, (uint32_t)H, 1};
    vkCmdCopyBufferToImage(u.cmd, u.staging, u.image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &cp);
    b.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    b.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    b.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
    vkCmdPipelineBarrier(u.cmd, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0, nullptr, 1, &b);
    VK_CHECK(vkEndCommandBuffer(u.cmd));
    VkSubmitInfo si = {VK_STRUCTURE_TYPE_SUBMIT_INFO};
    si.commandBufferCount = 1;
    si.pCommandBuffers = &u.cmd;
    VK_CHECK(vkResetFences(g.dev, 1, &u.fence));
    VK_CHECK(vkQueueSubmit(g.queue, 1, &si, u.fence));
    VK_CHECK(vkWaitForFences(g.dev, 1, &u.fence, VK_TRUE, 2000000000ull));
    u.layout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    return true;
}

// ---- events -------------------------------------------------------------------------------

struct Target {
    const char *name;
    vr::VROverlayHandle_t h;
};

bool g_quit = false;
int g_marker_x = -1, g_marker_y = -1;  // last click, image coordinates

void handle_event(const Target &t, const vr::VREvent_t &e) {
    switch (e.eventType) {
        case vr::VREvent_MouseMove:
        case vr::VREvent_MouseButtonDown:
        case vr::VREvent_MouseButtonUp: {
            const char *kind = e.eventType == vr::VREvent_MouseMove ? "MouseMove" : e.eventType == vr::VREvent_MouseButtonDown ? "MouseDown" : "MouseUp";
            float x = e.data.mouse.x, gy = e.data.mouse.y;
            logf("%s overlay=%s x=%.1f y=%.1f (flipped y=%.1f) button=%u", kind, t.name, x, gy, H - gy, e.data.mouse.button);
            if (e.eventType == vr::VREvent_MouseButtonDown) {
                g_marker_x = (int)x;
                g_marker_y = (int)(H - gy);
                if (in_keyboard(x, gy)) {
                    logf("KEYBOARD area clicked on overlay=%s: ShowKeyboardForOverlay", t.name);
                    vr::EVROverlayError err = vr::VROverlay()->ShowKeyboardForOverlay(
                        t.h, vr::k_EGamepadTextInputModeNormal, vr::k_EGamepadTextInputLineModeSingleLine, vr::KeyboardFlag_Modal,
                        "Frame Cord probe", 256, "", 1);
                    logf("ShowKeyboardForOverlay returned %d", (int)err);
                }
            }
            break;
        }
        case vr::VREvent_ScrollSmooth:
            logf("ScrollSmooth overlay=%s xdelta=%.3f ydelta=%.3f viewportscale=%.3f", t.name, e.data.scroll.xdelta, e.data.scroll.ydelta,
                 e.data.scroll.viewportscale);
            break;
        case vr::VREvent_KeyboardCharInput: {
            char buf[9] = {};
            memcpy(buf, e.data.keyboard.cNewInput, 8);
            logf("KeyboardCharInput overlay=%s text=\"%s\"", t.name, buf);
            break;
        }
        case vr::VREvent_KeyboardDone:
            logf("KeyboardDone overlay=%s", t.name);
            break;
        case vr::VREvent_OverlayShown:
            logf("OverlayShown overlay=%s", t.name);
            break;
        case vr::VREvent_OverlayHidden:
            logf("OverlayHidden overlay=%s", t.name);
            break;
        case vr::VREvent_ImageFailed:
            logf("ImageFailed overlay=%s", t.name);
            break;
        default:
            break;
    }
}

}  // namespace

int main(int argc, char **argv) {
    int seconds = 60;
    const char *logpath = nullptr;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--seconds") && i + 1 < argc) {
            seconds = atoi(argv[++i]);
        } else if (!strcmp(argv[i], "--log") && i + 1 < argc) {
            logpath = argv[++i];
        } else {
            fprintf(stderr, "usage: %s [--seconds N] [--log FILE]\n", argv[0]);
            return strcmp(argv[i], "-h") && strcmp(argv[i], "--help") ? 2 : 0;
        }
    }
    if (seconds < 1) seconds = 1;
    g_t0 = Clock::now();
    if (logpath && !(g_logfile = fopen(logpath, "w"))) {
        fprintf(stderr, "cannot write %s\n", logpath);
        return 2;
    }
    struct sigaction sa = {};
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, nullptr);
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGHUP, &sa, nullptr);  // the terminal or SSH session was closed

    logf("vr-probe starting, %d s", seconds);
    vr::EVRInitError ierr = vr::VRInitError_None;
    vr::IVRSystem *sys = connect_to_running_steamvr(ierr);
    if (!sys) {
        logf("VR_Init failed: %s (%s)", vr::VR_GetVRInitErrorAsSymbol(ierr), vr::VR_GetVRInitErrorAsEnglishDescription(ierr));
        return 3;
    }
    logf("VR_Init ok (VRApplication_Overlay), runtime %s", sys->GetRuntimeVersion());
    vr::IVROverlay *ov = vr::VROverlay();
    if (!ov) {
        logf("IVROverlay not available");
        vr::VR_Shutdown();
        return 3;
    }
    vr::IVRCompositor *vrcomp = vr::VRCompositor();
    if (!vrcomp) {
        logf("IVRCompositor not available (needed for the Vulkan extension lists)");
        vr::VR_Shutdown();
        return 5;
    }
    Gpu gpu;  // destroyed on every return path, i.e. after VR_Shutdown
    if (!init_vulkan(gpu, sys, vrcomp)) {
        logf("No usable Vulkan device; cannot submit overlay textures (exit 5)");
        vr::VR_Shutdown();
        return 5;
    }

    vr::VROverlayHandle_t dash = vr::k_ulOverlayHandleInvalid, dashThumb = vr::k_ulOverlayHandleInvalid, world = vr::k_ulOverlayHandleInvalid;
    vr::EVROverlayError e1 = ov->CreateDashboardOverlay("framecord.probe.dashboard", "Frame Cord probe", &dash, &dashThumb);
    vr::EVROverlayError e2 = ov->CreateOverlay("framecord.probe.world", "Frame Cord probe (world)", &world);
    logf("dashboard overlay create=%d handle=%llu, world overlay create=%d handle=%llu", (int)e1, (unsigned long long)dash, (int)e2,
         (unsigned long long)world);
    if (e1 != vr::VROverlayError_None || e2 != vr::VROverlayError_None) {
        if (e1 == vr::VROverlayError_None) ov->DestroyOverlay(dash);
        if (e2 == vr::VROverlayError_None) ov->DestroyOverlay(world);
        vr::VR_Shutdown();
        return 4;
    }
    Target targets[] = {{"dashboard", dash}, {"world", world}};
    gpu.up[0].name = "dashboard";
    gpu.up[0].h = dash;
    gpu.up[1].name = "world";
    gpu.up[1].h = world;

    const vr::HmdVector2_t scale = {{(float)W, (float)H}};
    for (const Target &t : targets) {
        ov->SetOverlayWidthInMeters(t.h, 1.0f);
        ov->SetOverlayInputMethod(t.h, vr::VROverlayInputMethod_Mouse);
        ov->SetOverlayMouseScale(t.h, &scale);
        ov->SetOverlayFlag(t.h, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
        ov->SetOverlayFlag(t.h, vr::VROverlayFlags_EnableClickStabilization, true);
    }

    // World overlay 1 m in front of the headset, facing it, fixed in the standing universe
    vr::TrackedDevicePose_t pose = {};
    for (int i = 0; i < 20; i++) {
        sys->GetDeviceToAbsoluteTrackingPose(vr::TrackingUniverseStanding, 0.0f, &pose, 1);
        if (pose.bPoseIsValid) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    if (pose.bPoseIsValid) {
        vr::HmdMatrix34_t m = pose.mDeviceToAbsoluteTracking;
        for (int r = 0; r < 3; r++) m.m[r][3] += -m.m[r][2] * 1.0f;  // HMD looks down its -Z axis
        vr::EVROverlayError te = ov->SetOverlayTransformAbsolute(world, vr::TrackingUniverseStanding, &m);
        logf("world overlay placed at %.2f %.2f %.2f (HMD at %.2f %.2f %.2f) result=%d", m.m[0][3], m.m[1][3], m.m[2][3],
             pose.mDeviceToAbsoluteTracking.m[0][3], pose.mDeviceToAbsoluteTracking.m[1][3], pose.mDeviceToAbsoluteTracking.m[2][3], (int)te);
    } else {
        vr::HmdMatrix34_t m = {{{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, -1.0f}}};
        vr::EVROverlayError te = ov->SetOverlayTransformTrackedDeviceRelative(world, vr::k_unTrackedDeviceIndex_Hmd, &m);
        logf("no valid HMD pose; world overlay head-locked 1 m ahead, result=%d", (int)te);
    }
    ov->ShowOverlay(world);

    Image base = make_base();
    std::map<int, long> err_counts;  // EVROverlayError -> occurrences
    int consec_errors = 0;
    bool gave_up = false;
    long uploads = 0, skipped = 0;
    auto upload = [&](Upload &u, long frame, std::vector<double> &set_ms, std::vector<double> &up_ms) {
        long bar = frame * 8 % (W - 80);
        long key = bar * 1000003L + (g_marker_x + 1) * 2003L + (g_marker_y + 1);
        if (u.has_texture && key == u.last_key) {  // nothing changed: keep the texture the runtime has
            skipped++;
            return;
        }
        auto t0 = Clock::now();
        Image im = base;
        im.fill((int)bar, H - 24, (int)bar + 80, H - 12, 0xFFFFFFFF);  // moving bar
        if (g_marker_x >= 0) im.fill(g_marker_x - 10, g_marker_y - 10, g_marker_x + 10, g_marker_y + 10, 0xFF0000FF);
        if (gpu.format == VK_FORMAT_B8G8R8A8_UNORM) {
            memcpy(u.mapped, im.px.data(), (size_t)W * H * 4);  // 0xAARRGGBB little endian == BGRA bytes
        } else {
            uint32_t *d = static_cast<uint32_t *>(u.mapped);
            for (int i = 0; i < W * H; i++) {
                uint32_t p = im.px[i];
                d[i] = (p & 0xFF00FF00u) | ((p >> 16) & 0xFFu) | ((p & 0xFFu) << 16);
            }
        }
        if (!gpu_copy(gpu, u)) {
            gave_up = true;
            logf("GPU upload failed for overlay=%s, stopping uploads", u.name);
            return;
        }
        up_ms.push_back(std::chrono::duration<double, std::milli>(Clock::now() - t0).count());
        vr::VRVulkanTextureData_t vt = {};
        vt.m_nImage = (uint64_t)u.image;
        vt.m_pDevice = (VkDevice_T *)gpu.dev;
        vt.m_pPhysicalDevice = (VkPhysicalDevice_T *)gpu.phys;
        vt.m_pInstance = (VkInstance_T *)gpu.inst;
        vt.m_pQueue = (VkQueue_T *)gpu.queue;
        vt.m_nQueueFamilyIndex = gpu.family;
        vt.m_nWidth = W;
        vt.m_nHeight = H;
        vt.m_nFormat = (uint32_t)gpu.format;
        vt.m_nSampleCount = 1;
        vr::Texture_t tex = {&vt, vr::TextureType_Vulkan, vr::ColorSpace_Auto};
        auto a = Clock::now();
        vr::EVROverlayError err = ov->SetOverlayTexture(u.h, &tex);
        set_ms.push_back(std::chrono::duration<double, std::milli>(Clock::now() - a).count());
        uploads++;
        u.last_key = key;
        if (err == vr::VROverlayError_None) {
            u.has_texture = true;
            consec_errors = 0;
        } else {
            u.last_key = -1;
            if (err_counts[(int)err]++ == 0) logf("SetOverlayTexture overlay=%s failed: %d (%s) [first occurrence of this code]", u.name, (int)err, ov->GetOverlayErrorNameFromEnum(err));
            if (++consec_errors >= MAX_CONSEC_ERRORS) {
                gave_up = true;
                logf("%d consecutive SetOverlayTexture errors (last %d); stopping uploads", consec_errors, (int)err);
            }
        }
    };

    std::vector<double> ms, ums;
    std::string comp = find_pid("vrcompositor");
    long comp_t0 = comp.empty() ? -1 : proc_ticks(comp), self_t0 = proc_ticks("self");
    auto run_t0 = Clock::now();
    logf("vrcompositor pid: %s", comp.empty() ? "not found" : comp.c_str());

    long frame = 0;
    auto deadline = run_t0 + std::chrono::seconds(seconds);
    while (!g_stop && !g_quit && Clock::now() < deadline) {
        auto frame_start = Clock::now();
        vr::VREvent_t e;
        while (sys->PollNextEvent(&e, sizeof e)) {
            if (e.eventType == vr::VREvent_Quit) {
                logf("Quit event received");
                g_quit = true;
                sys->AcknowledgeQuit_Exiting();
            }
        }
        for (const Target &t : targets)
            while (ov->PollNextOverlayEvent(t.h, &e, sizeof e)) handle_event(t, e);
        if (g_quit) break;
        for (Upload &u : gpu.up)
            if (!gave_up) upload(u, frame, ms, ums);
        if (gave_up) break;
        frame++;
        std::this_thread::sleep_until(frame_start + std::chrono::microseconds(1000000 / FPS));
    }
    if (g_stop) logf("Signal received, exiting");
    if (gave_up) logf("Uploads stopped because of errors");

    double wall = std::chrono::duration<double>(Clock::now() - run_t0).count();
    long self_t1 = proc_ticks("self"), comp_t1 = comp.empty() ? -1 : proc_ticks(comp);
    double hz = (double)sysconf(_SC_CLK_TCK);
    auto stats = [&](const char *label, std::vector<double> &v) {
        std::sort(v.begin(), v.end());
        double sum = 0;
        for (double x : v) sum += x;
        size_t n = v.size();
        if (n)
            logf("SUMMARY %s ms: avg=%.3f p95=%.3f max=%.3f (%zu calls)", label, sum / n, v[std::min(n - 1, (size_t)(0.95 * n))], v[n - 1], n);
        else
            logf("SUMMARY %s ms: no calls", label);
    };
    logf("SUMMARY run %.1f s, %ld frames, %ld texture uploads, %ld skipped as unchanged (%dx%d, 2 overlays, Vulkan %s)", wall, frame, uploads, skipped, W, H,
         gpu.device_name.c_str());
    stats("SetOverlayTexture", ms);
    stats("GPU upload (staging write + copy + fence)", ums);
    for (const auto &kv : err_counts) logf("SUMMARY SetOverlayTexture error %d (%s): %ld times", kv.first, ov->GetOverlayErrorNameFromEnum((vr::EVROverlayError)kv.first), kv.second);
    logf("SUMMARY CPU%% over the run: vr-probe=%.1f", wall > 0 && self_t0 >= 0 ? 100.0 * (self_t1 - self_t0) / hz / wall : -1.0);
    if (comp_t0 >= 0 && comp_t1 >= 0 && wall > 0)
        logf("SUMMARY CPU%% over the run: vrcompositor=%.1f (percent of one core)", 100.0 * (comp_t1 - comp_t0) / hz / wall);
    else
        logf("SUMMARY CPU%% over the run: vrcompositor=n/a (process not found)");

    // Shutdown order matters (on the Frame, vrcompositor crashed reading a client's overlay
    // memory after the client left): hide, give the compositor a frame or two, clear and
    // destroy, wait again, then disconnect. Vulkan images stay alive until after VR_Shutdown.
    ov->HideOverlay(dash);
    ov->HideOverlay(world);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    for (Upload &u : gpu.up) ov->ClearOverlayTexture(u.h);
    ov->DestroyOverlay(dash);
    ov->DestroyOverlay(world);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    vr::VR_Shutdown();
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    gpu.destroy();
    logf("Clean exit");
    if (g_logfile) fclose(g_logfile);
    return gave_up ? 6 : 0;
}
