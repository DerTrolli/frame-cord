// Vulkan side of fc-overlay: images created once, a persistent staging buffer per image, and
// partial (dirty rectangle) uploads. Adapted from app/vr-probe/src/probe.cpp (same extension
// lists, format choice and queue handling that worked on the Steam Frame); the probe itself is
// left untouched. The loader is dlopen()ed, so builds need only the Vulkan headers.
#pragma once
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>

#include <openvr.h>

#include <dlfcn.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

namespace vku {

using LogFn = void (*)(const char *fmt, ...);

#define VKU_FNS(X)                                                                                                      \
    X(vkDestroyInstance) X(vkEnumeratePhysicalDevices) X(vkGetPhysicalDeviceProperties)                                 \
    X(vkGetPhysicalDeviceQueueFamilyProperties) X(vkGetPhysicalDeviceMemoryProperties)                                  \
    X(vkGetPhysicalDeviceFormatProperties) X(vkCreateDevice) X(vkDestroyDevice) X(vkGetDeviceQueue)                     \
    X(vkCreateImage) X(vkDestroyImage) X(vkGetImageMemoryRequirements) X(vkAllocateMemory) X(vkFreeMemory)              \
    X(vkBindImageMemory) X(vkCreateBuffer) X(vkDestroyBuffer) X(vkGetBufferMemoryRequirements) X(vkBindBufferMemory)    \
    X(vkMapMemory) X(vkUnmapMemory) X(vkCreateCommandPool) X(vkDestroyCommandPool) X(vkAllocateCommandBuffers)          \
    X(vkBeginCommandBuffer) X(vkEndCommandBuffer) X(vkCmdPipelineBarrier) X(vkCmdCopyBufferToImage) X(vkQueueSubmit)    \
    X(vkCreateFence) X(vkDestroyFence) X(vkWaitForFences) X(vkResetFences) X(vkDeviceWaitIdle)

#define VKU_DECL(n) inline PFN_##n n = nullptr;
VKU_FNS(VKU_DECL)
#undef VKU_DECL
inline PFN_vkGetInstanceProcAddr vkGetInstanceProcAddr = nullptr;
inline PFN_vkCreateInstance vkCreateInstance = nullptr;

struct Upload {  // everything one overlay texture needs; all created once
    uint32_t w = 0, h = 0;
    vr::VROverlayHandle_t overlay = vr::k_ulOverlayHandleInvalid;
    VkImage image = VK_NULL_HANDLE;
    VkDeviceMemory image_mem = VK_NULL_HANDLE;
    VkBuffer staging = VK_NULL_HANDLE;
    VkDeviceMemory staging_mem = VK_NULL_HANDLE;
    uint8_t *mapped = nullptr;
    VkCommandBuffer cmd = VK_NULL_HANDLE;
    VkFence fence = VK_NULL_HANDLE;
    VkImageLayout layout = VK_IMAGE_LAYOUT_UNDEFINED;
    VkFormat format = VK_FORMAT_UNDEFINED;  // the device's when not set before init_upload
    bool has_texture = false;  // SetOverlayTexture succeeded at least once
};

struct Gpu {
    LogFn log = nullptr;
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
    std::vector<Upload *> owned;  // uploads made by init_upload, destroyed with the device

    ~Gpu() { destroy(); }

    void destroy_upload(Upload &u) {
        if (!dev) return;
        if (u.fence) vkDestroyFence(dev, u.fence, nullptr);
        if (u.mapped) vkUnmapMemory(dev, u.staging_mem);
        if (u.staging) vkDestroyBuffer(dev, u.staging, nullptr);
        if (u.staging_mem) vkFreeMemory(dev, u.staging_mem, nullptr);
        if (u.image) vkDestroyImage(dev, u.image, nullptr);
        if (u.image_mem) vkFreeMemory(dev, u.image_mem, nullptr);
        u = Upload();
    }

    // Destroys the uploads first, then the device (call after VR_Shutdown).
    void destroy() {
        if (dev) {
            vkDeviceWaitIdle(dev);
            for (Upload *u : owned) destroy_upload(*u);
            owned.clear();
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

inline std::vector<std::string> split_words(const std::string &s) {
    std::vector<std::string> out;
    std::istringstream is(s);
    std::string w;
    while (is >> w) out.push_back(w);
    return out;
}

template <class F>
std::vector<std::string> required_exts(F call) {
    uint32_t n = call(nullptr, 0);
    if (n == 0) return {};
    std::string buf(n, '\0');
    call(&buf[0], n);
    buf.resize(strlen(buf.c_str()));
    return split_words(buf);
}

inline std::vector<const char *> cstrs(const std::vector<std::string> &v) {
    std::vector<const char *> o;
    for (const std::string &s : v) o.push_back(s.c_str());
    return o;
}

#define VKU_CHECK(call)                                                       \
    do {                                                                      \
        VkResult r_ = (call);                                                 \
        if (r_ != VK_SUCCESS) {                                               \
            g.log("Vulkan: %s failed with VkResult %d", #call, (int)r_);      \
            return false;                                                     \
        }                                                                     \
    } while (0)

// Instance, device (with the extensions the runtime asks for), command pool.
inline bool init_device(Gpu &g, vr::IVRSystem *sys, vr::IVRCompositor *comp) {
    g.lib = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!g.lib) {
        g.log("Vulkan: cannot load libvulkan.so.1: %s", dlerror());
        return false;
    }
    vkGetInstanceProcAddr = (PFN_vkGetInstanceProcAddr)dlsym(g.lib, "vkGetInstanceProcAddr");
    if (!vkGetInstanceProcAddr) {
        g.log("Vulkan: vkGetInstanceProcAddr missing");
        return false;
    }
    vkCreateInstance = (PFN_vkCreateInstance)vkGetInstanceProcAddr(nullptr, "vkCreateInstance");
    if (!vkCreateInstance) return false;

    std::vector<std::string> iext = required_exts([&](char *b, uint32_t n) { return comp->GetVulkanInstanceExtensionsRequired(b, n); });
    std::string joined;
    for (const std::string &e : iext) joined += (joined.empty() ? "" : " ") + e;
    g.log("Vulkan instance extensions required by the runtime: %s", joined.empty() ? "(none)" : joined.c_str());
    std::vector<const char *> iext_c = cstrs(iext);

    VkApplicationInfo app = {VK_STRUCTURE_TYPE_APPLICATION_INFO};
    app.pApplicationName = "fc-overlay";
    app.apiVersion = VK_API_VERSION_1_1;  // core dedicated allocation
    VkInstanceCreateInfo ici = {VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
    ici.pApplicationInfo = &app;
    ici.enabledExtensionCount = (uint32_t)iext_c.size();
    ici.ppEnabledExtensionNames = iext_c.data();
    VKU_CHECK(vkCreateInstance(&ici, nullptr, &g.inst));
#define VKU_LOAD_I(n)                                      \
    n = (PFN_##n)vkGetInstanceProcAddr(g.inst, #n);        \
    if (!n) {                                              \
        g.log("Vulkan: %s missing", #n);                   \
        return false;                                      \
    }
    VKU_FNS(VKU_LOAD_I)
#undef VKU_LOAD_I

    uint32_t nd = 0;
    VKU_CHECK(vkEnumeratePhysicalDevices(g.inst, &nd, nullptr));
    if (nd == 0) {
        g.log("Vulkan: no physical device");
        return false;
    }
    std::vector<VkPhysicalDevice> devs(nd);
    VKU_CHECK(vkEnumeratePhysicalDevices(g.inst, &nd, devs.data()));
    uint64_t want = 0;
    sys->GetOutputDevice(&want, vr::TextureType_Vulkan, (VkInstance_T *)g.inst);
    g.phys = devs[0];
    bool matched = false;
    for (VkPhysicalDevice d : devs)
        if (want && (uint64_t)(uintptr_t)d == want) {
            g.phys = d;
            matched = true;
        }
    g.log("IVRSystem::GetOutputDevice(Vulkan) = %s", want ? (matched ? "matched a physical device" : "no match, using the first device") : "none, using the first device");
    VkPhysicalDeviceProperties pr;
    vkGetPhysicalDeviceProperties(g.phys, &pr);
    g.device_name = pr.deviceName;
    g.log("Vulkan device: %s (API %u.%u.%u, driver 0x%x)", pr.deviceName, VK_API_VERSION_MAJOR(pr.apiVersion), VK_API_VERSION_MINOR(pr.apiVersion),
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
        g.log("Vulkan: no graphics queue family");
        return false;
    }
    g.family = fam;

    // BGRA matches the bitmap Electron paints byte for byte; RGBA is the fallback (rows are swizzled)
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
        g.log("Vulkan: neither B8G8R8A8_UNORM nor R8G8B8A8_UNORM supports transfer+sampled with optimal tiling");
        return false;
    }
    g.log("Vulkan image format: %s (VkFormat %d), optimal tiling", g.format == VK_FORMAT_B8G8R8A8_UNORM ? "B8G8R8A8_UNORM" : "R8G8B8A8_UNORM", (int)g.format);

    std::vector<std::string> dext = required_exts([&](char *b, uint32_t n) { return comp->GetVulkanDeviceExtensionsRequired((VkPhysicalDevice_T *)g.phys, b, n); });
    joined.clear();
    for (const std::string &e : dext) joined += (joined.empty() ? "" : " ") + e;
    g.log("Vulkan device extensions required by the runtime: %s", joined.empty() ? "(none)" : joined.c_str());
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
    VKU_CHECK(vkCreateDevice(g.phys, &dci, nullptr, &g.dev));
    vkGetDeviceQueue(g.dev, fam, 0, &g.queue);

    VkCommandPoolCreateInfo pci = {VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    pci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    pci.queueFamilyIndex = fam;
    VKU_CHECK(vkCreateCommandPool(g.dev, &pci, nullptr, &g.pool));
    return true;
}

// Creates the image (w x h), a host visible staging buffer of the same size, command buffer and fence.
inline bool init_upload(Gpu &g, Upload &u, uint32_t w, uint32_t h) {
    u.w = w;
    u.h = h;
    if (u.format == VK_FORMAT_UNDEFINED) u.format = g.format;
    g.owned.push_back(&u);
    VkImageCreateInfo ii = {VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
    ii.imageType = VK_IMAGE_TYPE_2D;
    ii.format = u.format;
    ii.extent = {w, h, 1};
    ii.mipLevels = 1;
    ii.arrayLayers = 1;
    ii.samples = VK_SAMPLE_COUNT_1_BIT;
    ii.tiling = VK_IMAGE_TILING_OPTIMAL;
    ii.usage = VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
    ii.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    VKU_CHECK(vkCreateImage(g.dev, &ii, nullptr, &u.image));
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
        g.log("Vulkan: no memory type for the overlay image");
        return false;
    }
    VKU_CHECK(vkAllocateMemory(g.dev, &ai, nullptr, &u.image_mem));
    VKU_CHECK(vkBindImageMemory(g.dev, u.image, u.image_mem, 0));

    VkBufferCreateInfo bi = {VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
    bi.size = (VkDeviceSize)w * h * 4;
    bi.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
    bi.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    VKU_CHECK(vkCreateBuffer(g.dev, &bi, nullptr, &u.staging));
    vkGetBufferMemoryRequirements(g.dev, u.staging, &mr);
    VkMemoryAllocateInfo sa = {VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
    sa.allocationSize = mr.size;
    sa.memoryTypeIndex = g.find_mem(mr.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    if (sa.memoryTypeIndex == UINT32_MAX) {
        g.log("Vulkan: no host visible+coherent memory type for the staging buffer");
        return false;
    }
    VKU_CHECK(vkAllocateMemory(g.dev, &sa, nullptr, &u.staging_mem));
    VKU_CHECK(vkBindBufferMemory(g.dev, u.staging, u.staging_mem, 0));
    void *p = nullptr;
    VKU_CHECK(vkMapMemory(g.dev, u.staging_mem, 0, VK_WHOLE_SIZE, 0, &p));
    u.mapped = static_cast<uint8_t *>(p);
    memset(u.mapped, 0, (size_t)w * h * 4);

    VkCommandBufferAllocateInfo cai = {VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
    cai.commandPool = g.pool;
    cai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    cai.commandBufferCount = 1;
    VKU_CHECK(vkAllocateCommandBuffers(g.dev, &cai, &u.cmd));
    VkFenceCreateInfo fi = {VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
    VKU_CHECK(vkCreateFence(g.dev, &fi, nullptr, &u.fence));
    return true;
}

// Writes BGRA pixel rows (src, row pitch src_stride bytes, origin at the rectangle) into the
// staging buffer at (x, y), swizzling if the image format is RGBA.
inline void write_rect(Upload &u, const uint8_t *src, size_t src_stride, uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
    for (uint32_t r = 0; r < h; r++) {
        const uint8_t *s = src + (size_t)r * src_stride;
        uint8_t *d = u.mapped + ((size_t)(y + r) * u.w + x) * 4;
        if (u.format == VK_FORMAT_B8G8R8A8_UNORM) {
            memcpy(d, s, (size_t)w * 4);
        } else {
            for (uint32_t i = 0; i < w; i++) {
                d[i * 4 + 0] = s[i * 4 + 2];
                d[i * 4 + 1] = s[i * 4 + 1];
                d[i * 4 + 2] = s[i * 4 + 0];
                d[i * 4 + 3] = s[i * 4 + 3];
            }
        }
    }
}

// Copies the rectangle from the staging buffer into the image and leaves the image in
// TRANSFER_SRC_OPTIMAL (what OpenVR expects). Returns after the GPU is done.
inline bool copy_rect(Gpu &g, Upload &u, uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
    VkCommandBufferBeginInfo bi = {VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    VKU_CHECK(vkBeginCommandBuffer(u.cmd, &bi));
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
    cp.bufferOffset = ((VkDeviceSize)y * u.w + x) * 4;
    cp.bufferRowLength = u.w;
    cp.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    cp.imageOffset = {(int32_t)x, (int32_t)y, 0};
    cp.imageExtent = {w, h, 1};
    vkCmdCopyBufferToImage(u.cmd, u.staging, u.image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &cp);
    b.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    b.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    b.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
    vkCmdPipelineBarrier(u.cmd, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0, nullptr, 1, &b);
    VKU_CHECK(vkEndCommandBuffer(u.cmd));
    VkSubmitInfo si = {VK_STRUCTURE_TYPE_SUBMIT_INFO};
    si.commandBufferCount = 1;
    si.pCommandBuffers = &u.cmd;
    VKU_CHECK(vkResetFences(g.dev, 1, &u.fence));
    VKU_CHECK(vkQueueSubmit(g.queue, 1, &si, u.fence));
    VKU_CHECK(vkWaitForFences(g.dev, 1, &u.fence, VK_TRUE, 2000000000ull));
    u.layout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    return true;
}

// Hands the image to an overlay. SteamVR copies it during the call, so one image can serve two overlays.
inline vr::EVROverlayError submit_to(vr::IVROverlay *ov, Gpu &g, Upload &u, vr::VROverlayHandle_t overlay) {
    vr::VRVulkanTextureData_t vt = {};
    vt.m_nImage = (uint64_t)u.image;
    vt.m_pDevice = (VkDevice_T *)g.dev;
    vt.m_pPhysicalDevice = (VkPhysicalDevice_T *)g.phys;
    vt.m_pInstance = (VkInstance_T *)g.inst;
    vt.m_pQueue = (VkQueue_T *)g.queue;
    vt.m_nQueueFamilyIndex = g.family;
    vt.m_nWidth = u.w;
    vt.m_nHeight = u.h;
    vt.m_nFormat = (uint32_t)u.format;
    vt.m_nSampleCount = 1;
    vr::Texture_t tex = {&vt, vr::TextureType_Vulkan, vr::ColorSpace_Auto};
    vr::EVROverlayError err = ov->SetOverlayTexture(overlay, &tex);
    if (err == vr::VROverlayError_None) u.has_texture = true;
    return err;
}
inline vr::EVROverlayError submit(vr::IVROverlay *ov, Gpu &g, Upload &u) { return submit_to(ov, g, u, u.overlay); }

}  // namespace vku
