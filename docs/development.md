# Development

```bash
npm test
```

The tests never touch your own Claude Code files: they build a fake home folder under the system temp folder (`test/fixtures.js`) and point the server at it with `DOCKET_SKILLS_CLAUDE_DIR`, `DOCKET_SKILLS_CLAUDE_JSON` and `DOCKET_SKILLS_DATA`.
