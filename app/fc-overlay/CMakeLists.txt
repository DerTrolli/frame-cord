# fc-overlay: the Frame Cord SteamVR overlay helper (see src/fc-overlay.cpp).
#
#   cmake -S app/fc-overlay -B build -DFC_OVERLAY_OPENVR_DIR=<dir from ../vr-probe/fetch-openvr.sh>
#         [-DFC_OVERLAY_MOCK=ON]   build + link against ../vr-probe/mock/mock_openvr.cpp (tests, no SteamVR)
#
# Without FC_OVERLAY_MOCK the helper links against <OPENVR_DIR>/libopenvr_api.so (ARM64 for the Frame).
# Both outputs go to <build>/bin so that rpath $ORIGIN finds libopenvr_api.so next to the helper.
cmake_minimum_required(VERSION 3.16)
project(fc-overlay CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
set(FC_OVERLAY_OPENVR_DIR "" CACHE PATH "Directory with openvr.h (and libopenvr_api.so unless mocked)")
option(FC_OVERLAY_MOCK "Build and link the mock libopenvr_api.so" OFF)
if(NOT EXISTS "${FC_OVERLAY_OPENVR_DIR}/openvr.h")
  message(FATAL_ERROR "FC_OVERLAY_OPENVR_DIR must contain openvr.h (run app/vr-probe/fetch-openvr.sh)")
endif()
set(MOCK_DIR "${CMAKE_SOURCE_DIR}/../vr-probe/mock")

set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
set(CMAKE_LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
add_compile_options(-Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers -Wno-deprecated-declarations)
if(FC_OVERLAY_MOCK)
  add_compile_options(-Werror)  # not for the release build: a newer compiler with a new warning must not stop it
endif()
find_package(Threads REQUIRED)
# The Frame's SteamOS may have an older libstdc++ than the CI runner
add_link_options(-static-libstdc++ -static-libgcc)

add_executable(fc-overlay src/fc-overlay.cpp)
# Vulkan headers only (the loader is dlopen()ed at run time, so cross builds need no arm64 libvulkan)
find_path(FC_OVERLAY_VULKAN_INCLUDE vulkan/vulkan.h)
if(NOT FC_OVERLAY_VULKAN_INCLUDE)
  message(FATAL_ERROR "vulkan/vulkan.h not found (apt install libvulkan-dev)")
endif()
target_include_directories(fc-overlay SYSTEM PRIVATE "${FC_OVERLAY_OPENVR_DIR}" "${FC_OVERLAY_VULKAN_INCLUDE}")
target_link_libraries(fc-overlay PRIVATE ${CMAKE_DL_LIBS} Threads::Threads)
set_target_properties(fc-overlay PROPERTIES
  BUILD_RPATH "\$ORIGIN" INSTALL_RPATH "\$ORIGIN" BUILD_WITH_INSTALL_RPATH ON)

if(FC_OVERLAY_MOCK)
  # Stub overrides for every pure virtual of IVRSystem / IVROverlay / IVRCompositor from the pinned header
  find_package(Python3 REQUIRED COMPONENTS Interpreter)
  set(GEN "${CMAKE_BINARY_DIR}/gen")
  file(MAKE_DIRECTORY "${GEN}")
  add_custom_command(
    OUTPUT "${GEN}/stubs_system.inc" "${GEN}/stubs_overlay.inc" "${GEN}/stubs_compositor.inc" "${GEN}/stubs_input.inc" "${GEN}/stubs_applications.inc" "${GEN}/stubs_models.inc"
    COMMAND "${Python3_EXECUTABLE}" -I "${MOCK_DIR}/gen_stubs.py" "${FC_OVERLAY_OPENVR_DIR}/openvr.h" "${GEN}"
    DEPENDS "${MOCK_DIR}/gen_stubs.py" "${FC_OVERLAY_OPENVR_DIR}/openvr.h")
  add_library(openvr_api SHARED "${MOCK_DIR}/mock_openvr.cpp" "${GEN}/stubs_system.inc" "${GEN}/stubs_overlay.inc" "${GEN}/stubs_compositor.inc" "${GEN}/stubs_input.inc" "${GEN}/stubs_applications.inc" "${GEN}/stubs_models.inc")
  target_include_directories(openvr_api SYSTEM PRIVATE "${FC_OVERLAY_OPENVR_DIR}")
  target_include_directories(openvr_api PRIVATE "${GEN}")
  set_target_properties(openvr_api PROPERTIES CXX_VISIBILITY_PRESET default)
  add_dependencies(fc-overlay openvr_api)
  target_link_options(fc-overlay PRIVATE "LINKER:--no-as-needed")
  target_link_directories(fc-overlay PRIVATE "${CMAKE_BINARY_DIR}/bin")
else()
  if(NOT EXISTS "${FC_OVERLAY_OPENVR_DIR}/libopenvr_api.so")
    message(FATAL_ERROR "${FC_OVERLAY_OPENVR_DIR}/libopenvr_api.so missing")
  endif()
  target_link_directories(fc-overlay PRIVATE "${FC_OVERLAY_OPENVR_DIR}")
endif()
# The SDK's .so has no SONAME; -l: records NEEDED as plain libopenvr_api.so (found via $ORIGIN)
target_link_libraries(fc-overlay PRIVATE -l:libopenvr_api.so)
