# Included at every project() call of the pinned server source (see
# scripts/native-build.js). Once the whole source tree is read, it links
# parent.cpp into the server target named by OPEN_DIVE_TARGET, so the server
# exits as soon as Open Dive closes its stdin pipe or stops.
get_property(_opendive_parent_done GLOBAL PROPERTY OPEN_DIVE_PARENT_DEFERRED)
if(NOT _opendive_parent_done)
  set_property(GLOBAL PROPERTY OPEN_DIVE_PARENT_DEFERRED TRUE)
  set_property(GLOBAL PROPERTY OPEN_DIVE_PARENT_SOURCE
    "${CMAKE_CURRENT_LIST_DIR}/parent.cpp")
  function(_opendive_link_parent)
    get_property(_source GLOBAL PROPERTY OPEN_DIVE_PARENT_SOURCE)
    if(NOT TARGET ${OPEN_DIVE_TARGET})
      message(FATAL_ERROR "Open Dive: no target named ${OPEN_DIVE_TARGET}.")
    endif()
    target_sources(${OPEN_DIVE_TARGET} PRIVATE "${_source}")
  endfunction()
  cmake_language(DEFER DIRECTORY "${CMAKE_SOURCE_DIR}"
    CALL _opendive_link_parent)
endif()
