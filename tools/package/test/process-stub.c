/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * A stand-in for a terminal, a multiplexer or a shell in vimma-open's tests on macOS
 * (tools/package/test/vimma-open.test.ts, tools/e2e/macos-app-routes.ts): copied under the
 * program's name, it runs `argv[1]` with the rest of its arguments as its child and exits with
 * the child's status, so each copy stays the parent of the next. A compiled program, because
 * macOS names a script's process after its interpreter, not after the script.
 */
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char **argv) {
  if (argc < 2) return 64;
  pid_t pid = fork();
  if (pid < 0) return 71;
  if (pid == 0) {
    execv(argv[1], argv + 1);
    _exit(127);
  }
  int status = 0;
  if (waitpid(pid, &status, 0) < 0) return 71;
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
