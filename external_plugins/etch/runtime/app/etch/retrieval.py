"""Language-agnostic text features and relevance scoring for Etch recall.

No CJK-only or other single-language branch exists here: every script goes
through the same Unicode normalization, word-token matching and character
n-gram overlap. Function-character filtering is a multilingual stop list, not
a language-specific recall path.
"""

from __future__ import annotations

import re
import threading
import unicodedata
from collections import Counter, OrderedDict
from dataclasses import dataclass

_WORD_RE = re.compile(r"[^\W_]+", re.UNICODE)

# Common function words / particles across the languages we test. They only
# reduce noise; content in any language still goes through the same pipeline.
_WORD_STOPWORDS = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "but", "by", "can",
        "could", "did", "do", "does", "for", "from", "has", "have", "how",
        "i", "in", "is", "it", "its", "me", "my", "of", "on", "or", "our",
        "should", "so", "that", "the", "their", "them", "then", "there",
        "these", "they", "this", "those", "to", "use", "used", "uses",
        "using", "was", "we", "were", "what", "when", "where", "which",
        "who", "why", "will", "with", "would", "you", "your",
    }
)
_FUNCTION_CHARS = frozenset(
    "我你他她它们这那哪个是什么怎样如何谁吗呢吧啊呀哦嗯的了着请问帮该"
)

#: Minimum text score treated as a hit. Calibrated against noise queries in
#: the multilingual test matrix; scores are in [0, 1].
MIN_RELEVANCE = 0.18

# Process-local candidate feature cache. It only holds derived counters in
# memory (never written to disk), is bounded by entries and total characters,
# and returns the exact same features as recomputing them.
_CANDIDATE_CACHE_MAX_ENTRIES = 2_048
_CANDIDATE_CACHE_MAX_CHARS = 200_000
_CANDIDATE_CACHE_MAX_TEXT_CHARS = 100_000
_CANDIDATE_CACHE: OrderedDict[str, _CandidateFeatures] = OrderedDict()
_CANDIDATE_CACHE_CHARS = 0
_CANDIDATE_CACHE_LOCK = threading.Lock()


@dataclass(frozen=True)
class _QueryWord:
    text: str
    length: int
    non_ascii: bool


@dataclass(frozen=True)
class PreparedQuery:
    words: tuple[str, ...]
    content_words: tuple[_QueryWord, ...]
    bigrams: Counter[str]
    trigrams: Counter[str]
    chars: str
    bigram_total: int
    trigram_total: int

    def __iter__(self):
        # Preserve the historical 4-tuple unpacking order for callers that
        # only inspect prepared query features.
        return iter((list(self.words), self.bigrams, self.trigrams, self.chars))


@dataclass(frozen=True)
class _CandidateFeatures:
    words: tuple[tuple[str, int], ...]
    chars: str
    bigrams: Counter[str]
    trigrams: Counter[str]
    cost: int


def normalize(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def _query_word(text: str) -> _QueryWord:
    return _QueryWord(text, len(text), any(ord(ch) > 127 for ch in text))


def _match_word_prepared(
    query_word: _QueryWord, candidate_word: str, candidate_len: int
) -> float:
    if query_word.text == candidate_word:
        return 1.0
    shorter = min(query_word.length, candidate_len)
    if shorter >= 4:
        prefix = 0
        while (
            prefix < shorter
            and query_word.text[prefix] == candidate_word[prefix]
        ):
            prefix += 1
        if prefix >= max(3, int(shorter * 0.6)):
            return 0.7
    if query_word.length >= 2 and query_word.non_ascii:
        if query_word.text in candidate_word or candidate_word in query_word.text:
            return 0.6
    if (
        query_word.length >= 3
        and candidate_len >= 3
        and (query_word.text in candidate_word or candidate_word in query_word.text)
    ):
        return 0.6
    return 0.0


def _match_word(query_word: str, candidate_word: str) -> float:
    return _match_word_prepared(
        _query_word(query_word), candidate_word, len(candidate_word)
    )


def _char_ngrams(filtered: str) -> tuple[Counter[str], Counter[str]]:
    if len(filtered) > 1:
        bigrams = Counter(filtered[i : i + 2] for i in range(len(filtered) - 1))
    else:
        bigrams = Counter([filtered]) if filtered else Counter()
    if len(filtered) > 2:
        trigrams = Counter(filtered[i : i + 3] for i in range(len(filtered) - 2))
    else:
        trigrams = Counter()
    return bigrams, trigrams


def features(text: str) -> tuple[list[str], Counter[str], Counter[str]]:
    normalized = normalize(text)
    words = [
        word
        for word in _WORD_RE.findall(normalized)
        if word not in _WORD_STOPWORDS
    ]
    chars = "".join(ch for ch in normalized if ch.isalnum())
    filtered = "".join(ch for ch in chars if ch not in _FUNCTION_CHARS)
    bigrams, trigrams = _char_ngrams(filtered)
    return words, bigrams, trigrams


def prepare_query(
    query: str,
) -> PreparedQuery | None:
    if not isinstance(query, str) or not query.strip():
        return None
    normalized = normalize(query)
    words = tuple(
        word
        for word in _WORD_RE.findall(normalized)
        if word not in _WORD_STOPWORDS
    )
    chars = "".join(ch for ch in normalized if ch.isalnum())
    filtered = "".join(ch for ch in chars if ch not in _FUNCTION_CHARS)
    bigrams, trigrams = _char_ngrams(filtered)
    content_words = tuple(
        _query_word(word) for word in words if len(word) >= 2
    )
    return PreparedQuery(
        words=words,
        content_words=content_words,
        bigrams=bigrams,
        trigrams=trigrams,
        chars=filtered,
        bigram_total=sum(bigrams.values()),
        trigram_total=sum(trigrams.values()),
    )


def _ngram_coverage(
    query_ngrams: Counter[str],
    query_total: int,
    candidate_ngrams: Counter[str],
) -> float:
    if not query_total:
        return 0.0
    if len(candidate_ngrams) < len(query_ngrams):
        overlap = sum(
            min(count, query_ngrams.get(gram, 0))
            for gram, count in candidate_ngrams.items()
        )
    else:
        overlap = sum(
            min(count, candidate_ngrams.get(gram, 0))
            for gram, count in query_ngrams.items()
        )
    return overlap / query_total


def _coerce_prepared(
    prepared: PreparedQuery | tuple | None,
) -> PreparedQuery | None:
    if prepared is None or isinstance(prepared, PreparedQuery):
        return prepared
    if isinstance(prepared, tuple) and len(prepared) == 4:
        words, bigrams, trigrams, chars = prepared
        words = tuple(words)
        content_words = tuple(
            _query_word(word) for word in words if len(word) >= 2
        )
        return PreparedQuery(
            words=words,
            content_words=content_words,
            bigrams=bigrams,
            trigrams=trigrams,
            chars=chars,
            bigram_total=sum(bigrams.values()),
            trigram_total=sum(trigrams.values()),
        )
    return prepared


def _build_candidate_features(candidate: str) -> _CandidateFeatures:
    normalized = normalize(candidate)
    words = tuple(
        (word, len(word))
        for word in _WORD_RE.findall(normalized)
        if word not in _WORD_STOPWORDS
    )
    chars = "".join(
        ch for ch in normalized if ch.isalnum() and ch not in _FUNCTION_CHARS
    )
    bigrams, trigrams = _char_ngrams(chars)
    return _CandidateFeatures(
        words=words,
        chars=chars,
        bigrams=bigrams,
        trigrams=trigrams,
        cost=len(candidate),
    )


def _candidate_features(candidate: str) -> _CandidateFeatures:
    global _CANDIDATE_CACHE_CHARS
    cacheable = len(candidate) <= _CANDIDATE_CACHE_MAX_TEXT_CHARS
    if cacheable:
        with _CANDIDATE_CACHE_LOCK:
            cached = _CANDIDATE_CACHE.get(candidate)
            if cached is not None:
                _CANDIDATE_CACHE.move_to_end(candidate)
                return cached
    computed = _build_candidate_features(candidate)
    if cacheable and computed.cost <= _CANDIDATE_CACHE_MAX_CHARS:
        with _CANDIDATE_CACHE_LOCK:
            cached = _CANDIDATE_CACHE.get(candidate)
            if cached is not None:
                _CANDIDATE_CACHE.move_to_end(candidate)
                return cached
            while _CANDIDATE_CACHE and (
                len(_CANDIDATE_CACHE) >= _CANDIDATE_CACHE_MAX_ENTRIES
                or _CANDIDATE_CACHE_CHARS + computed.cost > _CANDIDATE_CACHE_MAX_CHARS
            ):
                _, evicted = _CANDIDATE_CACHE.popitem(last=False)
                _CANDIDATE_CACHE_CHARS -= evicted.cost
            _CANDIDATE_CACHE[candidate] = computed
            _CANDIDATE_CACHE_CHARS += computed.cost
    return computed


def clear_candidate_cache() -> None:
    """Clear the process-local candidate feature cache."""
    global _CANDIDATE_CACHE_CHARS
    with _CANDIDATE_CACHE_LOCK:
        _CANDIDATE_CACHE.clear()
        _CANDIDATE_CACHE_CHARS = 0


def text_score_prepared(
    prepared: PreparedQuery | tuple | None,
    candidate: str,
) -> float:
    if prepared is None or not isinstance(candidate, str) or not candidate.strip():
        return 0.0
    query = _coerce_prepared(prepared)
    if query is None:
        return 0.0
    candidate_features = _candidate_features(candidate)
    if len(query.chars) == 1:
        return 1.0 if query.chars in candidate_features.chars else 0.0
    if query.content_words:
        matched = 0.0
        for word in query.content_words:
            best = 0.0
            for token, token_len in candidate_features.words:
                value = _match_word_prepared(word, token, token_len)
                if value > best:
                    best = value
                    if best == 1.0:
                        break
            matched += best
        word_cov = matched / len(query.content_words)
    else:
        word_cov = 0.0
    bigram_cov = _ngram_coverage(
        query.bigrams,
        query.bigram_total,
        candidate_features.bigrams,
    )
    trigram_cov = _ngram_coverage(
        query.trigrams,
        query.trigram_total,
        candidate_features.trigrams,
    )
    score = 0.5 * word_cov + 0.35 * bigram_cov + 0.15 * trigram_cov
    return round(min(1.0, max(0.0, score)), 6)


def text_score(query: str, candidate: str) -> float:
    """Return a language-neutral relevance score in [0, 1]."""
    return text_score_prepared(prepare_query(query), candidate)


def score_with_signals_prepared(
    prepared: PreparedQuery | tuple | None,
    candidate: str,
    *,
    salience: float = 0.0,
    age_days: float | None = None,
) -> float:
    base = text_score_prepared(prepared, candidate)
    if base <= 0.0:
        return 0.0
    signal = max(0.0, min(1.0, float(salience))) * 0.03
    if age_days is not None and age_days >= 0:
        signal += 0.01 / (1.0 + age_days / 30.0)
    return round(base + signal, 6)


def score_with_signals(
    query: str,
    candidate: str,
    *,
    salience: float = 0.0,
    age_days: float | None = None,
) -> float:
    """Text relevance plus small deterministic signals for ranking ties."""
    return score_with_signals_prepared(
        prepare_query(query), candidate, salience=salience, age_days=age_days
    )
