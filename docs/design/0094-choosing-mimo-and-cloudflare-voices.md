# Choosing Xiaomi MiMo and Cloudflare Workers AI Voices

The first release of these two Providers covers both Reading and Downloads. [Issue 405](https://github.com/xujialiu/OpenReader/issues/405).

## Xiaomi MiMo

The agreed selection starts with eight named Voices. For Chinese these are 冰糖, 茉莉, 苏打 and 白桦. For English they are Mia, Chloe, Milo and Dean. A reader can choose one by name and download chapters in that Voice. Designing a new Voice from a description or cloning one from a recording would require the reader to supply and manage material of their own. Both are outside this release. [Xiaomi’s Voice guide](https://mimo.mi.com/docs/en-US/quick-start/usage-guide/audio/speech-synthesis).

## Cloudflare Workers AI

The agreed selection covers Aura 1 English, Aura 2 English and Aura 2 Spanish. Keeping both English Models makes the list longer and lets someone who reads with an Aura 1 Voice such as Angus keep that choice on the phone. MeloTTS has been retired by Cloudflare, including its Chinese, Japanese and Korean Voices. [Aura 1 Voices](https://developers.cloudflare.com/workers-ai/models/aura-1/) · [Cloudflare’s retirement notice](https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/).

## Setup and selection

With Xiaomi MiMo, the reader enters one key and pick a Voice by name under Chinese or English. Xiaomi’s regional default already points to one of those Voices. Naming the speaker lets someone who chooses Mia ask for Mia on either account.

With Cloudflare Workers AI, the reader enters an Account ID and an API Token. The Voice list shows the Models available to that account. For example, a reader who downloads a chapter with “Luna · Aura 1” can also choose “Luna · Aura 2” for the same chapter. Switching back to the first Luna plays the recording already on the phone.

Both Providers follow the existing connection test and first-use consent. Testing a connection uses no speech quota. When the reader first asks a Provider to speak Document text for Reading or a Download, OpenReader asks for consent. The highlight follows one sentence at a time.
