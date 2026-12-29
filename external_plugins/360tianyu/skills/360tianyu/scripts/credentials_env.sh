#!/usr/bin/env bash
# User-operated, session-only credential input; Bash 3.2 or later.
set +x +v
set +u

usage() {
    printf '%s\n' \
        'Usage: bash credentials_env.sh check hardening|detection|both' \
        '       bash credentials_env.sh run hardening|detection|both -- CLIENT [ARG ...]' >&2
    exit 2
}

[[ $# -ge 2 ]] || usage
mode=$1
category=$2
shift 2
case "$category" in
    hardening) names=(TIANYU_JIAGU_API_ID TIANYU_JIAGU_API_KEY) ;;
    detection) names=(TIANYU_SCAN_API_ID TIANYU_SCAN_API_KEY) ;;
    both) names=(TIANYU_JIAGU_API_ID TIANYU_JIAGU_API_KEY TIANYU_SCAN_API_ID TIANYU_SCAN_API_KEY) ;;
    *) usage ;;
esac

case "$mode" in
    check)
        [[ $# -eq 0 ]] || usage
        ready=true
        separator=''
        printf '{"category":"%s","fields":{' "$category"
        for name in "${names[@]}"; do
            present=false
            if [[ -n ${!name} ]]; then
                present=true
            else
                ready=false
            fi
            printf '%s"%s":%s' "$separator" "$name" "$present"
            separator=,
        done
        printf '},"ready":%s}\n' "$ready"
        [[ $ready == true ]]
        exit $?
        ;;
    run)
        [[ $# -ge 2 && $1 == -- && -n $2 ]] || usage
        shift
        # Resolve the launcher before collecting any private input.
        if ! command -v "$1" >/dev/null 2>&1; then
            printf '%s\n' 'Client launcher unavailable; verify its executable path first.' >&2
            exit 2
        fi
        if [[ ! -t 0 || ! -t 1 || ! -t 2 ]]; then
            printf '%s\n' 'Run this mode yourself in a local interactive terminal; piped input is refused.' >&2
            exit 2
        fi
        for name in "${names[@]}"; do
            export -n "$name"
        done
        # Disable echo before displaying the first prompt, including fast paste.
        if ! terminal_state=$(stty -g 2>/dev/null) || ! stty -echo 2>/dev/null; then
            printf '%s\n' 'Cannot enable hidden input; client not started.' >&2
            exit 2
        fi
        restore_terminal() {
            stty "$terminal_state" 2>/dev/null
        }
        trap restore_terminal EXIT
        trap 'printf "\nInput cancelled; client not started.\n" >&2; exit 130' INT
        trap 'exit 143' TERM
        trap 'exit 129' HUP
        for name in "${names[@]}"; do
            if ! IFS= read -r -s -p "Enter ${name} (hidden): " "$name"; then
                printf '\n%s\n' 'Input incomplete; client not started.' >&2
                exit 1
            fi
            printf '\n' >&2
            if [[ -z ${!name} ]]; then
                printf '%s\n' 'Empty value refused; client not started.' >&2
                exit 1
            fi
        done
        if ! restore_terminal; then
            printf '%s\n' 'Cannot restore terminal settings; client not started. Run stty echo in this terminal.' >&2
            exit 2
        fi
        trap - EXIT INT TERM HUP
        for name in "${names[@]}"; do
            export "$name"
        done
        printf '%s\n' 'Starting client with session-only configuration.' >&2
        exec -- "$@"
        ;;
    *) usage ;;
esac
