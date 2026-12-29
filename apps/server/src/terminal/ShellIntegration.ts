import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { ShellCandidate } from "./Manager.ts";

/**
 * Startup files that make zsh, bash and fish report each command with OSC 133 marks: where the
 * prompt (A), the typed text (B) and the output (C) start, and the exit code (D). At each prompt they
 * also report the current folder with OSC 7. They load the person's own startup files and leave
 * those untouched.
 */

// redraw=0: the terminal would otherwise erase the prompt on every resize and wait for a redraw,
// which does not come while a scrollback replay is being fitted.
const PROMPT_START = "133;A;redraw=0";

// What fish and other programs use when XDG_DATA_DIRS is not set.
const DEFAULT_DATA_DIRS = "/usr/local/share:/usr/share";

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
  local REPLY
  emulate -L zsh -o extendedglob
  if (( _fox_state == 0 )); then
    # The rc files have run by now. A shell that already reports its commands is left to it.
    if (( \${+functions[iterm2_precmd]} + \${+functions[_ghostty_precmd]} +
          \${+functions[_ksi_precmd]} + \${+functions[__vsc_precmd]} +
          \${+functions[__wezterm_semantic_precmd]} )) ||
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
  if (( \${+__p9k_instant_prompt_active} )); then
    # powerlevel10k shows a stand-in prompt and is about to draw over it. A new line would move it.
    print -n '\e]133;P;k=i\a' >$TTY
  else
    # Also starts a fresh line, so zsh does not draw the prompt over output with no final newline.
    print -n '\e]${PROMPT_START}\a' >$TTY
  fi
  _fox_state=1
  _fox_encode $PWD
  print -n "\e]7;file://$HOST$REPLY\a" >$TTY
  if [[ $PS1 != *']133;'* ]]; then
    # A lone % at the end would swallow the mark that follows it.
    [[ $PS1 == (|*[^%])%(%%)# ]] && PS1+=%
    local input_mark='133;B'
    if (( ! \${+functions[_zsh_highlight]} && ! \${+functions[_fast_highlight]} &&
          ! \${+functions[fast-highlight-process]} )); then
      input_mark+=';fox_plain_input=1'
    fi
    # ZLE can redraw PS1 away from column zero. A would insert a line feed, moving its cursor.
    PS1=$'%{\e]133;P;k=i;redraw=0\a%}'$PS1$'%{\e]'$input_mark$'\a%}'
  fi
}

_fox_encode() {
  emulate -L zsh -o extendedglob -o no_multibyte
  local MATCH MBEGIN MEND
  REPLY=\${1//(#m)[^a-zA-Z0-9\/_.~-]/%\${(l:2::0:)$(( [##16] #MATCH ))}}
}

_fox_preexec() {
  emulate -L zsh -o no_multibyte
  local REPLY
  _fox_encode "\${1[1,512]}"
  _fox_state=2
  print -n "\e]133;C;cmdline_url=$REPLY\a" >$TTY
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
for __fox_none in __iterm2_prompt_command __ghostty_precmd _ksi_prompt_command __vsc_prompt_cmd \
  __wezterm_semantic_precmd; do
  ! declare -F "$__fox_none" >/dev/null || return 0
done

__fox_none= __fox_ran=0 __fox_code=0 __fox_history=

__fox_before() {
  __fox_code=$?
  # Older bash-preexec runs first and does not hand the exit code on.
  [[ $PROMPT_COMMAND != __bp_precmd_invoke_cmd* ]] || __fox_code=$__bp_last_ret_value
  ((__fox_ran)) && builtin printf '\e]133;D;%s\a' "$__fox_code"
  __fox_ran=0
  return "$__fox_code"
}

# Leaves the text, encoded for a URL, in __fox_encoded.
__fox_encode() {
  local LC_ALL=C text=$1 char code i
  __fox_encoded=
  for ((i = 0; i < \${#text}; i++)); do
    char=\${text:i:1}
    case $char in
      [a-zA-Z0-9/_.~-]) __fox_encoded+=$char ;;
      *)
        builtin printf -v code %d "'$char"
        builtin printf -v char '%%%02X' $((code & 255))
        __fox_encoded+=$char
        ;;
    esac
  done
}

__fox_after() {
  if [[ $PS1 != *']133;'* ]]; then
    PS1='\[\e]${PROMPT_START}\a\]'$PS1'\[\e]133;B;fox_plain_input=1\a\]'
  fi
  local __fox_encoded
  __fox_encode "$PWD"
  builtin printf '\e]7;file://%s%s\a' "$HOSTNAME" "$__fox_encoded"
  __fox_history=$(__fox_last_entry)
  # bash-preexec takes the next command for the typed one once this has run, and the first time it
  # is set up before this runs. It must see the typed command and not this function.
  if declare -F __bp_interactive_mode >/dev/null; then __bp_interactive_mode force; fi
}

# Prints the last history entry with its number. The prompt's own number differs between versions.
__fox_last_entry() { HISTTIMEFORMAT= builtin history 1; }

# Prints the command that is about to run, unless history left it out.
__fox_command() {
  local LC_ALL=C text __fox_encoded
  text=$(__fox_last_entry)
  # One character marks an edited entry and one separates it, so typed spaces in front stay.
  [[ $text =~ ^[[:space:]]*([0-9]+)[*[:space:]][[:space:]](.*)$ ]] || return
  local number=\${BASH_REMATCH[1]} typed=\${BASH_REMATCH[2]}
  [[ ! $__fox_history =~ ^[[:space:]]*([0-9]+) || \${BASH_REMATCH[1]} != "$number" ]] || return
  __fox_encode "\${typed:0:512}"
  builtin printf ';cmdline_url=%s' "$__fox_encoded"
}

PS0=$PS0'\${__fox_none:$((__fox_ran=1,0)):0}\e]133;C$(__fox_command)\a'
# bash-preexec rewrites the first element at the first prompt and puts its own hooks around what it
# finds there, so ours go inside the elements that exist and add none.
if ((\${#PROMPT_COMMAND[@]} > 1)); then
  __fox_none=("\${!PROMPT_COMMAND[@]}")
  PROMPT_COMMAND[__fox_none[0]]=$'__fox_before\n'\${PROMPT_COMMAND[__fox_none[0]]}
  PROMPT_COMMAND[__fox_none[-1]]+=$'\n__fox_after'
  unset __fox_none
else
  PROMPT_COMMAND=$'__fox_before\n'"\${PROMPT_COMMAND[*]}"$'\n__fox_after'
fi
__fox_none=
# A nested bash has none of these functions.
export -n PROMPT_COMMAND
`;

const FISH = script`# Found by fish through XDG_DATA_DIRS. Take only our own folder out again: the person's conf.d files
# have run by now and may have changed the others.
set -l own (string replace -r '/fish/vendor_conf\.d$' '' -- (status dirname))
set -l rest
for folder in (string split ':' -- $XDG_DATA_DIRS)
    test "$folder" = "$own"; or set -a rest $folder
end
if set -q FOX_DEFAULT_XDG_DATA_DIRS; and test "$rest" = '${DEFAULT_DATA_DIRS.replace(":", " ")}'
    set -e XDG_DATA_DIRS
else
    set -gx XDG_DATA_DIRS (string join ':' -- $rest)
end
set -e FOX_DEFAULT_XDG_DATA_DIRS

# fish 4 reports its commands by itself.
status is-interactive; and string match -qr '^[0-3]\.' -- $version; or exit

function __fox_prompt --on-event fish_prompt
    # config.fish has run by the first prompt. A shell that already reports its commands is left to it.
    if not set -q __fox_ready
        set -g __fox_ready
        for name in iterm2_prompt_mark __ghostty_mark_prompt_start __ksi_mark_prompt_start __vsc_cmd_executed
            if functions -q $name
                functions -e __fox_preexec __fox_postexec __fox_prompt
                return
            end
        end
    end
    printf '\e]${PROMPT_START}\a'
    printf '\e]7;file://%s%s\a' "$hostname" (string escape --style=url -- "$PWD")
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
  ["fish/fish/vendor_conf.d/fox-shell-integration.fish", FISH],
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
          XDG_DATA_DIRS: `${directory}/fish:${env.XDG_DATA_DIRS || DEFAULT_DATA_DIRS}`,
          ...(env.XDG_DATA_DIRS ? {} : { FOX_DEFAULT_XDG_DATA_DIRS: "1" }),
        },
      };
    default:
      return candidate;
  }
}
