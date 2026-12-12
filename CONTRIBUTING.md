# Contributing to Amalgative Redline

Pull requests are welcome from anyone.

## License of contributions

Amalgative Redline is released under the Apache License 2.0 (see [`LICENSE`](LICENSE)
and [`NOTICE`](NOTICE)). By submitting a contribution you agree that it is licensed
under the same terms, as section 5 of the license describes. No separate contributor
license agreement is needed.

The names and logos "Amalgative" and "Amalgative Redline" are trademarks of
Amalgative LLC and are not licensed by the Apache License (section 6).

## Before you open a pull request

- **Discuss larger changes first.** Open an issue describing what you want to
  change and why, so the design can be agreed before you spend time on it. Small
  fixes can go straight to a pull request.
- **Run the checks yourself.** Every pull request runs the gate
  (`.github/workflows/gate.yml`), which runs the test suite, builds the web
  bundle, runs `bundle-audit`, runs `cargo test` and `cargo check`, checks
  license notices, and checks window permissions:

      npm ci
      npm test
      npm run build
      npm run gate

  Some test suites need private test drawings and skip, with a reason, without
  them; that is expected. Nothing should fail. The gate needs no secrets, so it
  runs the same on a pull request from a fork.
- **Add a test for what you change.** A fix comes with a test that fails without
  it. A new behaviour comes with tests that pin it.
- **Keep the existing style.** Files are formatted by hand; please do not run a
  code formatter over files you did not otherwise change.

## Reporting a problem

Use Help ▸ Open an Issue on GitHub… in the app, or open an issue here. GitHub
issues are public: please do not include project names, drawings or anything
private. For anything private, use Help ▸ Report an Issue…, which sends an email.
