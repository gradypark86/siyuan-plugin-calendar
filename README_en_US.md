# SiYuan Note Calendar Panel Plugin

[简体中文](https://github.com/gradypark86/siyuan-plugin-calendar/blob/main/README.md) \| English

A SiYuan Note calendar panel plugin that allows quick creation of periodic notes such as daily, weekly, monthly, and yearly notes, with automatic template loading support.

![Project Screenshot](https://imgs.pprain.space/2026/01/41d3d243f69952db7cf91a75d4963246.png)

## Main Features

- Calendar Features
  - Optional button entry location
  - Optional display of week numbers
  - Optional start day of the week (Sunday/Monday)
  - Optional week number rule (calendar week / ISO 8601, under Advanced settings; switching rules does not affect existing weekly notes)
  - Adaptive width scaling in sidebar mode
  - Click on a date to quickly create or jump to that day's daily note
  - Support switching between multiple notebooks
- Periodic Note Features
  - Optional weekly note feature; when enabled, click on the week number to create a corresponding weekly note, or automatically create the current week's note when creating a daily note
  - Supports customizing creation paths and templates for weekly, monthly, and yearly notes
  - When all date expressions in a monthly or yearly path use the same `ISOWeekDate` weekday with numeric formats, that weekday determines the period. For example, with `{{ (now | ISOWeekDate 1) | date "200601" }}`, Friday, May 1, 2026 belongs to `202604` because its Monday is April 27. Existing period attributes are preserved.
- Custom Configuration
  - Configure the time when a new day begins
- Support for all platforms
- Optional LvSpeed Switch home widget
  - When LvSpeed Switch is installed, Calendar registers a read-only “Recent periodic notes” widget. Add it from LvSpeed Switch's widget store to show attributed weekly, monthly, and yearly notes from the selected notebook; clicking an item opens the corresponding document.
  - If LvSpeed Switch is absent or incompatible, Calendar's calendar and periodic-note features continue to work normally. Run “Backfill Attributes” first if historical periodic notes do not yet have document attributes.
- Document attributes and “Backfill Attributes”
  - Since v0.5.0, periodic notes created through the panel automatically get document attributes. For periodic notes that already have attributes, the panel can still locate and open the original note through its attributes even if you later change its title or storage path.
  - When loading week numbers, the panel first uses document attributes to determine whether a weekly note exists. For historical weekly notes without attributes, clicking the corresponding week number attempts a storage-path lookup and automatically backfills the attributes when the note is found.
  - “Backfill Attributes” reads the selected notebook in pages and checks full paths against the configured weekly, monthly, and yearly templates. It covers dates from January 2025 onward and earlier years identified in document paths. Review the preview to confirm the changes. The plugin skips duplicate paths and conflicting periods and reports the results.
  - Before changing periodic-note paths or the week-number rule, we recommend running “Backfill Attributes” under Advanced Settings to avoid creating blank weekly notes when existing notes cannot be located. Custom paths that cannot be recognized automatically may still require clicking the corresponding periodic-note entry to backfill manually.

## References and Thanks

- This project is modified based on [Siyuan Arco Calendar](https://github.com/svchord/siyuan-arco-calendar), thank you very much.
- The weekly note functionality was added based on the blue print of [Obsidian Calendar Plugin](https://github.com/liamcain/obsidian-calendar-plugin), thank you very much.
- The periodic note functionality was added based on the blueprint of [Obsidian Periodic Notes](https://github.com/liamcain/obsidian-periodic-notes), thank you very much.
- This project was completed with the assistance of GitHub Copilot, thank you very much.
- Thank you for using this plugin. Still learning the ropes of plugin development—thanks for your patience if things aren't perfect yet! Issues and PRs are welcome.

## License

MIT License
