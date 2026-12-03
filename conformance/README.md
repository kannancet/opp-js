# OPP conformance fixtures

One privacy model, one destination registry and a list of cases. An implementation of section 5 of the
specification conforms when, for every case in `cases.json`, it resolves `destination` and `mode` against
`destinations.yaml` and returns exactly the expected `action`, `rule`, `unmet` and `obligations` for `class`.
Every document in `invalid/` must be rejected.

`today` is the date the case is evaluated on (evidence expiry). All data is fictional.
