#!/bin/sh
set -eu
IFS= read -r line || line=''
printf 'DELIVERED:%s\n' "$line"
