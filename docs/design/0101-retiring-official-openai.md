# One entry for OpenAI Compatible

[Issue 588](https://github.com/xujialiu/OpenReader/issues/588) removes the separate OpenAI entry from Settings and the Voice drawer. OpenAI Compatible keeps its name. Settings lists Providers in alphabetical order by name. The Voice drawer uses that same order for Enabled Providers. Servers that support this way of generating speech have their own Models and schedules.

## Why

A reader expects to hear a question in a book exactly where it appears. A conversational service can answer the question instead. In a short test it even added a description of Paris. Explicit reading instructions helped on that example. They gave too little evidence to trust the same approach with a whole book.

[The Provider selection principle](../PHILOSOPHY.md) gives priority to services that can reliably read the supplied words. OpenReader will keep using the speech service at the configured Address while it supports the chosen Model. When that Model retires, the reader can choose a different service. The app never picks another paid service or Voice for them.

## What happens on upgrade

There is room for one configuration. The first available choice in this list wins.

1. OpenAI Compatible with Enabled on
2. OpenAI with Enabled on
3. OpenAI Compatible with saved settings and Enabled off
4. OpenAI with saved settings and Enabled off

When OpenAI wins, its Address, API key, Model, Sentences at once and Enabled state move together. The selected OpenAI Voice stays selected. Any previous server's Extra headers are removed. The app asks for Consent before sending text to the migrated Address. Clear the transferred key before entering a different Address.

When OpenAI Compatible wins, it keeps its own configuration. The old OpenAI key is removed from the device. If the old OpenAI Voice was selected, choose a Voice before generating more audio.

## Previously paid audio

Open Download and use Switch voice to choose an earlier recording. Manage downloads still lets the reader delete it. A Voice whose service was displaced can play saved passages and stops at the first missing one. Replacing the older recordings with fresh speech would risk charging twice. Removing their Voice would make a paid recording unreachable.
