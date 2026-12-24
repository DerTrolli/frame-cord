# vr-probe: phase 0 SteamVR overlay probe for Frame Cord (see src/probe.cpp).
#
#   cmake -S app/vr-probe -B build -DVR_PROBE_OPENVR_DIR=<dir from fetch-openvr.sh>
#         [-DVR_PROBE_MOCK=ON]   build + link against mock/mock_openvr.cpp (tests, no SteamVR)
#
# Without VR_PROBE_MOCK the probe links against <OPENVR_DIR>/libopenvr_api.so (ARM64 for the Frame).
# Both outputs go to <build>/bin so that rpath $ORIGIN finds libopenvr_api.so next to the probe.
cmake_minimum_required(VERSION 3.16)
project(vr-probe CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
set(VR_PROBE_OPENVR_DIR "" CACHE PATH "Directory with openvr.h (and libopenvr_api.so unless mocked)")
option(VR_PROBE_MOCK "Build and link the mock libopenvr_api.so" OFF)
if(NOT EXISTS "${VR_PROBE_OPENVR_DIR}/openvr.h")
  message(FATAL_ERROR "VR_PROBE_OPENVR_DIR must contain openvr.h (run app/vr-probe/fetch-openvr.sh)")
endif()

set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
set(CMAKE_LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
add_compile_options(-Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers -Wno-deprecated-declarations)
# The Frame's SteamOS may have an older libstdc++ than the CI runner
add_link_options(-static-libstdc++ -static-libgcc)

add_executable(vr-probe src/probe.cpp)
# Vulkan headers only (the loader is dlopen()ed at run time, so cross builds need no arm64 libvulkan)
find_path(VR_PROBE_VULKAN_INCLUDE vulkan/vulkan.h)
if(NOT VR_PROBE_VULKAN_INCLUDE)
  message(FATAL_ERROR "vulkan/vulkan.h not found (apt install libvulkan-dev)")
endif()
target_include_directories(vr-probe SYSTEM PRIVATE "${VR_PROBE_OPENVR_DIR}" "${VR_PROBE_VULKAN_INCLUDE}")
target_link_libraries(vr-probe PRIVATE ${CMAKE_DL_LIBS})
set_target_properties(vr-probe PROPERTIES
  BUILD_RPATH "\$ORIGIN" INSTALL_RPATH "\$ORIGIN" BUILD_WITH_INSTALL_RPATH ON)

# fc-input-probe: what an overlay app can read about hands and controllers (no Vulkan, no overlay)
add_executable(fc-input-probe src/input-probe.cpp)
target_include_directories(fc-input-probe SYSTEM PRIVATE "${VR_PROBE_OPENVR_DIR}")
set_target_properties(fc-input-probe PROPERTIES
  BUILD_RPATH "\$ORIGIN" INSTALL_RPATH "\$ORIGIN" BUILD_WITH_INSTALL_RPATH ON)

# fc-game-probe: buttons, aim and laser while a VR game runs (needs the helper's Vulkan code for its test panel)
add_executable(fc-game-probe src/game-probe.cpp)
target_include_directories(fc-game-probe SYSTEM PRIVATE "${VR_PROBE_OPENVR_DIR}" "${VR_PROBE_VULKAN_INCLUDE}")
target_link_libraries(fc-game-probe PRIVATE ${CMAKE_DL_LIBS})
set_target_properties(fc-game-probe PROPERTIES
  BUILD_RPATH "\$ORIGIN" INSTALL_RPATH "\$ORIGIN" BUILD_WITH_INSTALL_RPATH ON)

if(VR_PROBE_MOCK)
  # Generate stub overrides for every pure virtual of IVRSystem / IVROverlay / IVRCompositor from the pinned header
  find_package(Python3 REQUIRED COMPONENTS Interpreter)
  set(GEN "${CMAKE_BINARY_DIR}/gen")
  file(MAKE_DIRECTORY "${GEN}")
  add_custom_command(
    OUTPUT "${GEN}/stubs_system.inc" "${GEN}/stubs_overlay.inc" "${GEN}/stubs_compositor.inc" "${GEN}/stubs_input.inc" "${GEN}/stubs_applications.inc" "${GEN}/stubs_models.inc"
    COMMAND "${Python3_EXECUTABLE}" -I "${CMAKE_SOURCE_DIR}/mock/gen_stubs.py"
            "${VR_PROBE_OPENVR_DIR}/openvr.h" "${GEN}"
    DEPENDS "${CMAKE_SOURCE_DIR}/mock/gen_stubs.py" "${VR_PROBE_OPENVR_DIR}/openvr.h")
  add_library(openvr_api SHARED mock/mock_openvr.cpp "${GEN}/stubs_system.inc" "${GEN}/stubs_overlay.inc" "${GEN}/stubs_compositor.inc" "${GEN}/stubs_input.inc" "${GEN}/stubs_applications.inc" "${GEN}/stubs_models.inc")
  target_include_directories(openvr_api SYSTEM PRIVATE "${VR_PROBE_OPENVR_DIR}")
  target_include_directories(openvr_api PRIVATE "${GEN}")
  set_target_properties(openvr_api PROPERTIES CXX_VISIBILITY_PRESET default)
  foreach(t vr-probe fc-input-probe fc-game-probe)
    add_dependencies(${t} openvr_api)
    target_link_options(${t} PRIVATE "LINKER:--no-as-needed")
    target_link_directories(${t} PRIVATE "${CMAKE_BINARY_DIR}/bin")
  endforeach()
else()
  if(NOT EXISTS "${VR_PROBE_OPENVR_DIR}/libopenvr_api.so")
    message(FATAL_ERROR "${VR_PROBE_OPENVR_DIR}/libopenvr_api.so missing")
  endif()
  target_link_directories(vr-probe PRIVATE "${VR_PROBE_OPENVR_DIR}")
  target_link_directories(fc-input-probe PRIVATE "${VR_PROBE_OPENVR_DIR}")
  target_link_directories(fc-game-probe PRIVATE "${VR_PROBE_OPENVR_DIR}")
endif()
# The SDK's .so has no SONAME; -l: records NEEDED as plain libopenvr_api.so (found via $ORIGIN)
target_link_libraries(vr-probe PRIVATE -l:libopenvr_api.so)
target_link_libraries(fc-input-probe PRIVATE -l:libopenvr_api.so)
target_link_libraries(fc-game-probe PRIVATE -l:libopenvr_api.so)
