#!/usr/bin/env bash
# Local, short-lived credentials. Requires Bash 3.2+, not Python.
set +x +v
set +u
set -f
umask 077
export LC_ALL=C

fail() { printf '%s\n' "$1" >&2; exit "${2:-2}"; }
usage() {
    fail 'Usage: credentials_session.sh create CATEGORY | check SESSION CATEGORY | run SESSION CATEGORY -- PROGRAM [ARG ...] | clear SESSION'
}
all_names=(TIANYU_JIAGU_API_ID TIANYU_JIAGU_API_KEY TIANYU_SCAN_API_ID TIANYU_SCAN_API_KEY)
names_for() {
    case "$1" in
        hardening) names=(TIANYU_JIAGU_API_ID TIANYU_JIAGU_API_KEY) ;;
        detection) names=(TIANYU_SCAN_API_ID TIANYU_SCAN_API_KEY) ;;
        both) names=("${all_names[@]}") ;;
        *) usage ;;
    esac
}
file_stat() {
    # GNU and BSD stat have different flags. Never print the file's contents.
    if stat -c '%a %h %s' -- "$1" 2>/dev/null; then return; fi
    stat -f '%Lp %l %z' "$1" 2>/dev/null
}
safe_file() {
    [[ -f $1 && ! -L $1 && -O $1 ]] || return 1
    local permission links bytes
    read -r permission links bytes <<EOF
$(file_stat "$1")
EOF
    [[ $permission == 600 && $links == 1 && $bytes =~ ^[0-9]+$ && $bytes -le 16384 ]]
}
safe_directory() {
    [[ $session == /* && -d $session && ! -L $session && -O $session ]] || return 1
    local permission ignored
    read -r permission ignored <<EOF
$(file_stat "$session")
EOF
    [[ $permission == 700 && ${session##*/} == 360tianyu-credentials.* ]]
}
read_session() {
    safe_directory && safe_file "$session/.session" || fail 'Unsafe or unavailable temporary credential reference.'
    local magic extra entry allowed name
    {
        IFS= read -r magic && IFS= read -r expires && IFS= read -r saved_category &&
        ! IFS= read -r extra && [[ -z $extra ]]
    } < "$session/.session" || fail 'Invalid temporary credential metadata.'
    [[ $magic == 360tianyu-session-v1 && $expires =~ ^[0-9]{10,11}$ ]] || fail 'Invalid temporary credential metadata.'
    names_for "$saved_category"
    saved_names=("${names[@]}")
    # Refuse unrelated entries, links, permissive files and incomplete sessions.
    for name in "${saved_names[@]}"; do
        safe_file "$session/$name" || fail 'Unsafe or incomplete temporary credential files.'
    done
    set +f
    shopt -s nullglob dotglob
    for entry in "$session"/*; do
        allowed=false
        [[ ${entry##*/} == .session ]] && allowed=true
        for name in "${saved_names[@]}"; do [[ ${entry##*/} == "$name" ]] && allowed=true; done
        [[ $allowed == true ]] || fail 'Unexpected file in temporary credential directory; no files removed.'
    done
    shopt -u nullglob dotglob
    set -f
}
remove_session() {
    local name
    for name in "${saved_names[@]}"; do rm -f -- "$session/$name" || return 1; done
    rm -f -- "$session/.session" && rmdir -- "$session"
}
require_fresh() {
    local now
    now=$(date +%s) || fail 'Cannot verify credential expiry.'
    [[ $now =~ ^[0-9]{10,11}$ ]] || fail 'Cannot verify credential expiry.'
    if [[ $expires -le $now ]]; then
        remove_session || fail 'Temporary credentials expired; cleanup requires attention.'
        printf '%s\n' '{"ready":false,"state":"expired","cleared":true}'
        exit 1
    fi
    [[ $expires -le $((now + 3600)) ]] || fail 'Invalid temporary credential lifetime.'
    [[ $saved_category == both || $saved_category == "$category" ]] || fail 'Credential category does not match this business.' 1
    names_for "$category"
}
load_fields() {
    local name extra
    for name in "${all_names[@]}"; do unset "$name"; done
    for name in "${names[@]}"; do
        {
            IFS= read -r "$name" && ! IFS= read -r extra && [[ -z $extra ]]
        } < "$session/$name" || fail 'Invalid temporary credential field.'
        [[ -n ${!name} ]] || fail 'Temporary credential field is empty.' 1
    done
}
redact_output() {
    local line name i j swap left_value right_value
    local redact_names=("${names[@]}")
    # Mask longer values first when one credential is a prefix of another.
    for ((i=0; i<${#redact_names[@]}; i++)); do
        for ((j=i+1; j<${#redact_names[@]}; j++)); do
            name=${redact_names[$i]}; left_value=${!name}
            name=${redact_names[$j]}; right_value=${!name}
            if [[ ${#left_value} -lt ${#right_value} ]]; then
                swap=${redact_names[$i]}; redact_names[$i]=${redact_names[$j]}; redact_names[$j]=$swap
            fi
        done
    done
    unset left_value right_value
    while IFS= read -r line || [[ -n $line ]]; do
        for name in "${redact_names[@]}"; do line=${line//"${!name}"/[REDACTED]}; done
        printf '%s\n' "$line"
    done
}

[[ $# -ge 1 ]] || usage
action=$1
shift
case "$action" in
    create)
        [[ $# -eq 1 ]] || usage
        category=$1
        names_for "$category"
        [[ -t 0 && -t 1 && -t 2 ]] || fail 'Run create yourself in an independent local interactive terminal; redirected input is refused.'
        for utility in stty mktemp stat date chmod rm rmdir; do
            command -v "$utility" >/dev/null 2>&1 || fail 'A required system utility is unavailable; no credentials collected.'
        done
        session=$(mktemp -d "${TMPDIR:-/tmp}/360tianyu-credentials.XXXXXXXX") || fail 'Cannot create private temporary directory.'
        session=$(cd -P -- "$session" && pwd) || fail 'Cannot resolve temporary directory.'
        saved_names=("${names[@]}")
        terminal_state=''
        finished=false
        cleanup_create() {
            [[ -z $terminal_state ]] || stty "$terminal_state" 2>/dev/null
            if [[ $finished != true ]]; then remove_session >/dev/null 2>&1; fi
        }
        trap cleanup_create EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        trap 'exit 129' HUP
        chmod 700 "$session" && safe_directory || fail 'Cannot restrict temporary directory access.'
        terminal_state=$(stty -g 2>/dev/null) && stty -echo 2>/dev/null || fail 'Cannot enable hidden input; no credentials collected.'
        for name in "${names[@]}"; do
            printf 'Enter %s (hidden): ' "$name" >&2
            IFS= read -r -s credential_value || fail 'Input cancelled; temporary credentials not saved.' 1
            printf '\n' >&2
            [[ -n $credential_value ]] || fail 'Empty input refused; temporary credentials not saved.' 1
            printf '%s\n' "$credential_value" > "$session/$name" || fail 'Cannot save temporary credential.'
            unset credential_value
        done
        now=$(date +%s) || fail 'Cannot set credential expiry.'
        [[ $now =~ ^[0-9]{10,11}$ ]] || fail 'Cannot set credential expiry.'
        expires=$((now + 3600))
        printf '360tianyu-session-v1\n%s\n%s\n' "$expires" "$category" > "$session/.session" || fail 'Cannot save temporary metadata.'
        stty "$terminal_state" 2>/dev/null || fail 'Cannot restore terminal; run stty echo in this terminal.'
        terminal_state=''
        read_session
        finished=true
        printf 'Temporary credential reference: %s\nExpires at Unix time: %s\n' "$session" "$expires"
        ;;
    check|run|clear)
        [[ $# -ge 1 ]] || usage
        session=$1
        shift
        if [[ $action == clear ]]; then
            [[ $# -eq 0 ]] || usage
            read_session
            remove_session || fail 'Unable to clear this temporary credential reference.'
            printf '%s\n' '{"cleared":true}'
            exit 0
        fi
        [[ $# -ge 1 ]] || usage
        category=$1
        names_for "$category"
        shift
        if [[ $action == check ]]; then
            [[ $# -eq 0 ]] || usage
        else
            [[ $# -ge 2 && $1 == -- && -n $2 ]] || usage
            shift
            command -v "$1" >/dev/null 2>&1 || fail 'Business program unavailable; no request started.'
        fi
        read_session
        require_fresh
        load_fields
        if [[ $action == check ]]; then
            separator=''
            printf '{"source":"temporary","category":"%s","fields":{' "$category"
            for name in "${names[@]}"; do printf '%s"%s":true' "$separator" "$name"; separator=,; done
            printf '},"ready":true,"expires_at":%s}\n' "$expires"
        else
            # Only wrap an authorized business program with text output. Files go to disk.
            (for name in "${names[@]}"; do export "$name"; done; "$@") 2>&1 | redact_output
            exit "${PIPESTATUS[0]}"
        fi
        ;;
    *) usage ;;
esac
