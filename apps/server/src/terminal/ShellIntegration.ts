import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { ShellCandidate } from "./Manager.ts";

/**
 * Startup files that make zsh, bash and fish report each command with OSC 133 marks: where the
 * prompt (A), the typed text (B) and the output (C) start, and the exit code (D). They load the
 * person's own startup files and leave those untouched.
 */

// redraw=0: the terminal would otherwise erase the prompt on every resize and wait for a redraw,
// which does not come while a scrollback replay is being fitted.
const PROMPT_START = "133;A;redraw=0";

// Shell text with \e and $name as written; \${name} is the shell's, ${name} is ours.
const script = (text: TemplateStringsArray, ...values: ReadonlyArray<string>) =>
  String.raw(text, ...values).replaceAll("\\${", "${");

const ZSH_ENV = script`# Started by Fox through ZDOTDIR. Give ZDOTDIR back before any other startup file runs.
typeset -g _fox_dir=\${\${(%):-%x}:A:h}
if (( \${+FOX_USER_ZDOTDIR} )); then
  export ZDOTDIR=$FOX_USER_ZDOTDIR
  unset FOX_USER_ZDOTDIR
else
  unset ZDOTDIR
fi
{
  [[ -r \${ZDOTDIR-$HOME}/.zshenv ]] && source \${ZDOTDIR-$HOME}/.zshenv
} always {
  [[ -o interactive ]] && source $_fox_dir/fox.zsh
  unset _fox_dir
}
`;

const ZSH = script`typeset -gi _fox_state=0 # 0 before the first prompt, 1 at a prompt, 2 while a command runs
typeset -ga precmd_functions preexec_functions

_fox_precmd() {
  local -i code=$?
  emulate -L zsh -o extendedglob
  if (( _fox_state == 0 )); then
    # The rc files have run by now. A shell that already reports its commands is left to it.
    if (( \${+functions[iterm2_precmd]} + \${+functions[_ghostty_precmd]} +
          \${+functions[_ksi_precmd]} + \${+functions[__vsc_precmd]} )) ||
       [[ $PS1 == *']133;'* || $POWERLEVEL9K_TERM_SHELL_INTEGRATION == true ]]; then
      precmd_functions=(\${precmd_functions:#_fox_precmd})
      preexec_functions=(\${preexec_functions:#_fox_preexec})
      return
    fi
    # Themes that rebuild PS1 before each prompt must run first.
    precmd_functions=(\${precmd_functions:#_fox_precmd} _fox_precmd)
  elif (( _fox_state == 2 )); then
    print -n "\e]133;D;$code\a" >$TTY
  fi
  # Also starts a fresh line, so zsh does not draw the prompt over output with no final newline.
  print -n '\e]${PROMPT_START}\a' >$TTY
  _fox_state=1
  if [[ $PS1 != *']133;'* ]]; then
    # A lone % at the end would swallow the mark that follows it.
    [[ $PS1 == (|*[^%])%(%%)# ]] && PS1+=%
    PS1=$'%{\e]${PROMPT_START}\a%}'$PS1$'%{\e]133;B\a%}'
  fi
}

_fox_preexec() {
  emulate -L zsh -o extendedglob -o no_multibyte
  local MATCH MBEGIN MEND
  local text=\${1[1,512]}
  text=\${text//(#m)[^a-zA-Z0-9\/_.~-]/%\${(l:2::0:)$(( [##16] #MATCH ))}}
  _fox_state=2
  print -n "\e]133;C;cmdline_url=$text\a" >$TTY
}

precmd_functions+=(_fox_precmd)
preexec_functions+=(_fox_preexec)
`;

const BASH = script`# Started by Fox through --rcfile, which stands in for ~/.bashrc and for a login shell's files.
if [ -n "$FOX_BASH_LOGIN" ]; then
  unset FOX_BASH_LOGIN
  [ -r /etc/profile ] && . /etc/profile
  if [ -r ~/.bash_profile ]; then . ~/.bash_profile
  elif [ -r ~/.bash_login ]; then . ~/.bash_login
  elif [ -r ~/.profile ]; then . ~/.profile
  fi
elif [ -r ~/.bashrc ]; then
  . ~/.bashrc
fi

# PS0, which marks where output starts, came with bash 4.4.
((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404)) || return 0
shopt -q promptvars || return 0
# A shell that already reports its commands is left to it.
[[ $PS0$PS1 != *']133;'* ]] || return 0
! declare -F iterm2_preexec __ghostty_precmd _ksi_prompt_command __vsc_prompt_cmd >/dev/null || return 0

__fox_none= __fox_ran=0 __fox_code=0 __fox_history=

__fox_before() {
  __fox_code=$?
  ((__fox_ran)) && builtin printf '\e]133;D;%s\a' "$__fox_code"
  __fox_ran=0
  return "$__fox_code"
}

__fox_after() {
  if [[ $PS1 != *']133;'* ]]; then
    PS1='\[\e]${PROMPT_START}\a\]'$PS1'\[\e]133;B\a\]'
  fi
  local number='\!'
  __fox_history=\${number@P}
}

# Prints the command that is about to run, unless history left it out.
__fox_command() {
  [[ $1 != "$__fox_history" ]] || return
  local LC_ALL=C text char code encoded= i
  text=$(HISTTIMEFORMAT= builtin history 1)
  [[ $text =~ ^[[:space:]]*[0-9]+[*]?[[:space:]]+(.*)$ ]] || return
  text=\${BASH_REMATCH[1]:0:512}
  for ((i = 0; i < \${#text}; i++)); do
    char=\${text:i:1}
    case $char in
      [a-zA-Z0-9/_.~-]) encoded+=$char ;;
      *)
        builtin printf -v code %d "'$char"
        builtin printf -v char '%%%02X' $((code & 255))
        encoded+=$char
        ;;
    esac
  done
  builtin printf ';cmdline_url=%s' "$encoded"
}

PS0=$PS0'\${__fox_none:$((__fox_ran=1,0)):0}\e]133;C$(__fox_command \!)\a'
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501)); then
  PROMPT_COMMAND=(__fox_before "\${PROMPT_COMMAND[@]}" __fox_after)
else
  PROMPT_COMMAND=$'__fox_before\n'$PROMPT_COMMAND$'\n__fox_after'
  # A nested bash has none of these functions.
  export -n PROMPT_COMMAND
fi
`;

const FISH = script`# Found by fish through XDG_DATA_DIRS. Give it back before any program sees it.
if set -q FOX_USER_XDG_DATA_DIRS
    set -gx XDG_DATA_DIRS $FOX_USER_XDG_DATA_DIRS
    set -e FOX_USER_XDG_DATA_DIRS
else
    set -e XDG_DATA_DIRS
end

# fish 4 reports its commands by itself.
status is-interactive; and string match -qr '^[0-3]\.' -- $version; or exit

function __fox_prompt --on-event fish_prompt
    printf '\e]${PROMPT_START}\a'
end
function __fox_preexec --on-event fish_preexec
    printf '\e]133;C;cmdline_url=%s\a' (string sub -l 512 -- "$argv[1]" | string collect | string escape --style=url)
end
function __fox_postexec --on-event fish_postexec
    printf '\e]133;D;%s\a' $status
end
`;

const FILES = [
  ["zsh/.zshenv", ZSH_ENV],
  ["zsh/fox.zsh", ZSH],
  ["bash/fox.bash", BASH],
  ["share/fish/vendor_conf.d/fox.fish", FISH],
] as const;

export const writeShellIntegration = Effect.fn("terminal.writeShellIntegration")(function* (
  directory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [name, text] of FILES) {
    const file = path.join(directory, name);
    const current = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => null));
    if (current === text) continue;
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, text);
  }
});

/** The same shell, started so that it loads the files above. Other shells are returned as given. */
export function withShellIntegration(
  candidate: ShellCandidate,
  directory: string,
  env: NodeJS.ProcessEnv,
): ShellCandidate {
  switch (candidate.shell.split("/").at(-1)) {
    case "zsh":
      return {
        ...candidate,
        env: {
          ZDOTDIR: `${directory}/zsh`,
          ...(env.ZDOTDIR === undefined ? {} : { FOX_USER_ZDOTDIR: env.ZDOTDIR }),
        },
      };
    case "bash":
      return {
        shell: candidate.shell,
        // bash ignores --rcfile in a login shell, so the file reads the login files itself.
        args: ["--rcfile", `${directory}/bash/fox.bash`],
        ...(candidate.args?.includes("-l") ? { env: { FOX_BASH_LOGIN: "1" } } : {}),
      };
    case "fish":
      return {
        ...candidate,
        env: {
          XDG_DATA_DIRS: `${directory}/share:${env.XDG_DATA_DIRS || "/usr/local/share:/usr/share"}`,
          ...(env.XDG_DATA_DIRS === undefined ? {} : { FOX_USER_XDG_DATA_DIRS: env.XDG_DATA_DIRS }),
        },
      };
    default:
      return candidate;
  }
}
