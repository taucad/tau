// OpenCascade can follow a null pointer when it is handed a shape it did not expect. On a phone that
// closes the app, so a fault inside one of its calls becomes an error of the model instead.
#pragma once
#include <csetjmp>
#include <csignal>
#include <pthread.h>
#include <stdexcept>

namespace js {
struct Fault : std::runtime_error { Fault() : std::runtime_error("The shape could not be made. A smaller rounding or bevel, or a simpler step, may work") {} };

inline thread_local sigjmp_buf* landing = nullptr;
inline struct sigaction earlier[2];

inline void onFault(int number, siginfo_t* info, void* context) {
  if (sigjmp_buf* to = landing) {
    landing = nullptr;
    sigset_t one; sigemptyset(&one); sigaddset(&one, number); pthread_sigmask(SIG_UNBLOCK, &one, nullptr);
    siglongjmp(*to, 1);
  }
  // Not ours. Whoever was listening before decides, and without anyone the fault happens again and ends the app.
  const struct sigaction& next = earlier[number == SIGSEGV ? 0 : 1];
  if (next.sa_flags & SA_SIGINFO) next.sa_sigaction(number, info, context);
  else if (next.sa_handler != SIG_DFL && next.sa_handler != SIG_IGN) next.sa_handler(number);
  else signal(number, SIG_DFL);
}

inline void listen() {
  struct sigaction ours = {}; ours.sa_sigaction = onFault; ours.sa_flags = SA_SIGINFO | SA_ONSTACK; sigemptyset(&ours.sa_mask);
  sigaction(SIGSEGV, &ours, &earlier[0]); sigaction(SIGBUS, &ours, &earlier[1]);
}

// Runs one call. What the call had made when it failed is never freed, because it may be half built.
// The caller must hold on to what it passed in for the same reason.
template <class F> void guarded(F&& call) {
  static bool once = (listen(), true); (void)once;
  sigjmp_buf here; sigjmp_buf* outer = landing;
  struct Back { sigjmp_buf* to; ~Back() { landing = to; } } back{outer};
  if (sigsetjmp(here, 0)) throw Fault();
  landing = &here;
  call();
}
}
