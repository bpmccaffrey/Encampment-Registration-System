# Acknowledgments

## Origins

This tool was developed drawing on lessons learned from two prior events:

- **The 2025 MAWG Encampment** — real-world experience with check-in, status
  tracking, and room/flight assignment informed many of this project's
  design decisions (see `CLAUDE.md` for specifics — e.g. the shift from a
  hard-block to a warning-only cadet/senior room-pairing check).
- **The 2026 MAWG Conference** — an earlier check-in tool built for that
  event is this project's direct code ancestor. Its RZ-export sync logic
  and combined check-in/status-write pattern were carried forward and
  adapted here.

## AI Assistance

Most of the code in this repository was written by Claude (Anthropic),
directed and reviewed by [Brian McCaffrey](https://github.com/bpmccaffrey) —
architectural decisions, requirements, and design tradeoffs throughout (see
`CLAUDE.md`) reflect human judgment; Claude produced the implementation.

That review reflects the judgment of a volunteer, not a professional
registration-systems developer. As stated in the [LICENSE](LICENSE), this
software is provided "as is," without warranty of any kind, express or
implied, including without limitation the warranties of merchantability,
fitness for a particular purpose, and noninfringement. Anyone adapting or
relying on this tool for their own event should review and test it against
their own requirements first.
