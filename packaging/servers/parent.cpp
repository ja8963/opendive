// Linked into a packaged server (see parent.cmake). Open Dive starts the
// server with its stdin as a pipe and never writes to it. When Open Dive
// quits or crashes, the pipe closes and the server exits at once, so no
// speech server is ever left running on its own. Started by hand, with a
// console or no stdin at all, the server behaves as usual.
#include <cstdlib>
#include <thread>

#ifdef _WIN32
#include <windows.h>
#else
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace {

struct Lifeline {
  Lifeline() {
#ifdef _WIN32
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    if (in == nullptr || in == INVALID_HANDLE_VALUE ||
        GetFileType(in) != FILE_TYPE_PIPE)
      return;
    std::thread([in] {
      char buffer[256];
      DWORD count = 0;
      while (ReadFile(in, buffer, sizeof buffer, &count, nullptr) && count > 0) {
      }
      std::_Exit(0);
    }).detach();
#else
    struct stat info;
    if (fstat(STDIN_FILENO, &info) != 0 || !S_ISFIFO(info.st_mode)) return;
    std::thread([] {
      char buffer[256];
      while (read(STDIN_FILENO, buffer, sizeof buffer) > 0) {
      }
      std::_Exit(0);
    }).detach();
#endif
  }
};

const Lifeline lifeline;

}  // namespace
