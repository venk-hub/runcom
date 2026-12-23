# Stand-in helper tile: helper.sh ask|ask-unknown|done|done-silent|fail|hold. Stays in the foreground.
st() { printf '\033]7501;state=%s\007' "$1"; }
case "$1" in
  ask)          printf 'Would you like to run the following command?\n\n  $ npm test\n\n> 1. Yes, proceed (y)\n  3. No (esc)\n'; st blocked:kind=permission ;;
  ask-later)    st working; sleep 7; printf 'Would you like to run the following command?\n\n  $ npm test\n'; st blocked:kind=permission ;;
  ask-unknown)  printf 'Use the sample data or the client extract?\n'; st blocked:kind=question ;;
  done)         printf 'Scoring runs on sample data\n'; st "done:msg=$(printf 'Scoring runs' | base64)" ;;
  done-silent)  st done ;;
  fail)         printf '2 rows have no store id\n'; st "error:msg=$(printf '2 rows bad' | base64)" ;;
  *)            st working ;;
esac
read -r answer
st working
read -r again
