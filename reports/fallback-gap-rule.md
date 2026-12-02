# When a shared line is removed

## For editors and translators

A shared line can be a global, which any tooltip can use, or a named export, which comes from a specific tooltip. An import asks for that text. An alias gives a tooltip another number, and a retarget sends that number to a different tooltip.
English removal can go live once no English use will survive the publish. Removing just one translation is also blocked while that language would still use it.
Pending removal means English has stopped providing the line, and a translated copy remains available to that language’s published readers. Each language completes separately.
Before and at the 90-day deadline, a publish that includes the source or a reader keeps the translated line while a use remains. A publish that removes the last use can complete the removal immediately, including when it redirects the last alias use.
The clock starts when the English removal first goes live, including for a scheduled publish. After the deadline, publishing the source or a tooltip that already reads the line in that language completes the removal. Any remaining readers in that language fall back to English as whole tooltips.
A reader can use the line directly or through imports in that same language. An alias follows its published target for existing uses and its new target for uses after the publish. Imports in another language count only for that language.
An unsaved or saved-but-unpublished import cannot cause other tooltips to switch to English. A newly published reader can use a retained line through the deadline. After the deadline it uses English if it needs the removed line, while existing readers keep their translation until a qualifying publish.
A draft that itself falls back to English supplies only its English uses. A translation-only publish affects only its selected language. These rules apply to both globals and named exports.

## Contract

Evaluate at the signed or claimed publication instant. Compare `now > withdrawnAt + 90 UTC days`. Scope is the selected language for a translation publish and all languages for a whole publish. A source is a stable global ID or a canonical tooltip hash and export name. A reader can be a published tooltip or a shared definition that reads the source, including through other same-language text. A historical secondary that remains in output counts in its own language.

The existing English global removal proof also protects saved and scheduled English definitions. The Worker uses that verified proof for the requested source and language. This safeguard only refuses withdrawal while the evidence is current.

Use two internally consistent views. The published view uses published effective cells, aliases, and shared definitions. The prospective view substitutes the actual selection and its effective cells, aliases, and shared definitions. English copies, missing translations, and stale drafts replaced by English supply no translated edges. A selected reader removing a use can still qualify through its published path. An alias retarget itself qualifies for last-use cleanup if its old target was used and no effective published use will remain. Unselected scope and retained blocks carry forward their original timestamps. Below, **retire** means remove the retained declaration from that language, preserve the removal record, and refill that language's remaining affected output in English if needed.

| Row | Change and selection | Language and use state | Result |
|---|---|---|---|
| 1 | Publish an English removal, including a scheduled one | Effective English use survives in a tooltip or shared definition | Refuse that removal and identify its uses. |
| 2 | Publish an English removal with its English cleanup, or with no English readers | Effective uses remain in another language | Remove English and retain each used translation with the publication instant. |
| 3 | Same English removal | No use in a translated language | Remove that language's copy without a pending wait. |
| 4 | Publish an independent translated removal | Effective use in the selected language survives, including an independently preserved secondary | Refuse that removal and identify the same-language uses. Other languages do not make this refusal. |
| 5 | Publish an independent translated removal with its last use removed | No effective use in the selected language | Remove the translated copy. |
| 6 | Publish the pending source, a direct or nested published reader, or a published shared-text reader | In scope, before or at the deadline, use survives | Keep the translated line and its timestamp. |
| 7 | Publish the pending source or a published reader removing its last use, or retarget the last alias use | In scope, before or at the deadline, no effective use survives | Retire immediately. If another reader survives a retarget alone, keep its lane. |
| 8 | Publish the pending source, a direct or nested published reader, or a published shared-text reader | In scope and strictly past deadline, uses survive | Retire and refill remaining affected readers in English, including historical secondary text in the same language. |
| 9 | Publish a reader or source in one language, or select a tooltip linked via another language | Another pending language has no qualifying reader selected | Keep its retained line and timestamp. Apply the decision independently to each language, export name, and source. |
| 10 | Publish an unrelated tooltip, an unused alias retarget, or an alias retarget with a separate surviving use | No qualifying published reader or last-use cleanup for this language | Keep the lane, including past the deadline. |
| 11 | A new use exists only in an unsaved draft or saved outside the selection | Any deadline | **ROOT CALL.** Keep published relatedness and output. |
| 12 | Publish a new, usable same-language direct or nested reader, including through an unchanged alias or an alias retargeted onto the path | The selected tooltip had no published path to the line | **ROOT CALL.** It uses the retained line through the deadline and falls back afterward. The new path alone keeps the existing lane pending, so unselected readers keep their language. |
| 13 | Publish a new reader through an alias concurrently retargeted away from the old path (P1a) | The selected tooltip had no published path, and the proposed path goes elsewhere | **ROOT CALL.** Keep the old lane. Resolve the new import against its proposed target. |
| 14 | Select a stale or English-copy draft with a new translated import, or a missing translated cell (P1b) | No same-language published path | **ROOT CALL.** Keep the old lane. An English result supplies no translated use. If the selected tooltip already had a translated published path, apply rows 6–8 to that path. |
| 15 | Retarget a selected old reader away from a pending source | Its new target has a usable translation | Apply rows 6–8 to the old lane using published relatedness. Resolve the selected reader's Review Next and published output through the new target. |
| 16 | Retarget onto a source in the same selection as its first English removal | Prospective translated use of that source | Apply rows 1–3 using the new alias identity and the source's retained translated line. Review Next uses the same translated line. |
| 17 | Publish restored English text | The same declaration is available again | Clear its pending removal. Subsequent withdrawals start a new clock. |
| 18 | Publish before the translation-age fence is active | Any selection or language | Use the legacy rules and outputs. |

The publisher's source transition matrix covers rows 1–5, 17, and 18. The named and global withdrawal matrices cover rows 6–16. Each runs the signed publish and checks both converters. Scheduled publication uses the same decision at activation.
