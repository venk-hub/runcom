# Sourced (not executed) in a pane's own shell by `runcom run`, so `cd`, exports and aliases behave normally:
#   . "$GT_RUN" <nonce> '<command>'
# Prints an invisible marker before and after the command so Runcom can pick out its output and exit code.
# Works in zsh and bash.
printf '\033]7770;S;%s\007' "$1"
eval "$2"
set -- "$1" "$?"
printf '\033]7770;E;%s;%s\007' "$1" "$2"
return "$2"
