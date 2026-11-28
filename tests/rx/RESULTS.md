# Prescription recognition — measured results

Generated 2026-11-28T21:41:15.122Z by `npm run rx:eval`. 20 labelled images, **20 of them synthetic**.

> **These numbers come from synthetic images only** (text rendered with handwriting-style fonts, then blurred / rotated / overwritten).
> They are *not* a measurement of accuracy on real doctors' handwriting, which is much harder. No real prescription samples were available.
> Add de-identified real samples to `tests/rx/real/` (see `tests/rx/README.md`) and re-run to measure that.

**How to read this:** a field only counts as correct if it matches exactly. "Wrong value given" is the safety number — a confident wrong value is worse than null. Null (abstained) is safe: the person must type it in. Fields the label marks as overwritten/illegible count as correct only when the system returns null.

## tesseract — OpenCV preprocessing OFF

Medicines found: 39/44 · spurious items: 2 · right medicine first in candidate list: 82% · right medicine anywhere in candidates: 82% · overwritten/illegible fields correctly rejected: 4/4

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 66% (29/44) | 65% (28/43) | 2 | 13 |
| strength | 52% (23/44) | 51% (22/43) | 0 | 21 |
| dosage | 73% (32/44) | 68% (26/38) | 0 | 12 |
| route | 98% (43/44) | 89% (8/9) | 0 | 1 |
| frequency | 77% (34/44) | 77% (33/43) | 0 | 10 |
| duration | 77% (34/44) | 70% (23/33) | 0 | 10 |

<details><summary>By category</summary>

### clean (4 images, 9 medicines; found 9)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 100% (9/9) | 100% (9/9) | 0 | 0 |
| strength | 100% (9/9) | 100% (9/9) | 0 | 0 |
| dosage | 100% (9/9) | 100% (8/8) | 0 | 0 |
| route | 100% (9/9) | 100% (2/2) | 0 | 0 |
| frequency | 100% (9/9) | 100% (9/9) | 0 | 0 |
| duration | 100% (9/9) | 100% (7/7) | 0 | 0 |

### handwritten (4 images, 9 medicines; found 8)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 56% (5/9) | 56% (5/9) | 1 | 3 |
| strength | 22% (2/9) | 22% (2/9) | 0 | 7 |
| dosage | 56% (5/9) | 50% (4/8) | 0 | 4 |
| route | 100% (9/9) | 100% (2/2) | 0 | 0 |
| frequency | 67% (6/9) | 67% (6/9) | 0 | 3 |
| duration | 56% (5/9) | 43% (3/7) | 0 | 4 |

### blurry (4 images, 9 medicines; found 9)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 78% (7/9) | 78% (7/9) | 1 | 1 |
| strength | 56% (5/9) | 56% (5/9) | 0 | 4 |
| dosage | 89% (8/9) | 88% (7/8) | 0 | 1 |
| route | 100% (9/9) | 100% (2/2) | 0 | 0 |
| frequency | 100% (9/9) | 100% (9/9) | 0 | 0 |
| duration | 100% (9/9) | 100% (7/7) | 0 | 0 |

### rotated (4 images, 9 medicines; found 5)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 11% (1/9) | 11% (1/9) | 0 | 8 |
| strength | 22% (2/9) | 22% (2/9) | 0 | 7 |
| dosage | 22% (2/9) | 13% (1/8) | 0 | 7 |
| route | 89% (8/9) | 50% (1/2) | 0 | 1 |
| frequency | 22% (2/9) | 22% (2/9) | 0 | 7 |
| duration | 44% (4/9) | 29% (2/7) | 0 | 5 |

### overwritten (4 images, 8 medicines; found 8)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 88% (7/8) | 86% (6/7) | 0 | 1 |
| strength | 63% (5/8) | 57% (4/7) | 0 | 3 |
| dosage | 100% (8/8) | 100% (6/6) | 0 | 0 |
| route | 100% (8/8) | 100% (1/1) | 0 | 0 |
| frequency | 100% (8/8) | 100% (7/7) | 0 | 0 |
| duration | 88% (7/8) | 80% (4/5) | 0 | 1 |

</details>

## tesseract — OpenCV preprocessing ON

Medicines found: 42/44 · spurious items: 0 · right medicine first in candidate list: 93% · right medicine anywhere in candidates: 93% · overwritten/illegible fields correctly rejected: 4/4

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 82% (36/44) | 81% (35/43) | 0 | 8 |
| strength | 59% (26/44) | 58% (25/43) | 0 | 18 |
| dosage | 84% (37/44) | 82% (31/38) | 0 | 7 |
| route | 96% (42/44) | 89% (8/9) | 1 | 1 |
| frequency | 89% (39/44) | 88% (38/43) | 0 | 5 |
| duration | 86% (38/44) | 82% (27/33) | 1 | 5 |

<details><summary>By category</summary>

### clean (4 images, 9 medicines; found 9)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 100% (9/9) | 100% (9/9) | 0 | 0 |
| strength | 100% (9/9) | 100% (9/9) | 0 | 0 |
| dosage | 100% (9/9) | 100% (8/8) | 0 | 0 |
| route | 100% (9/9) | 100% (2/2) | 0 | 0 |
| frequency | 100% (9/9) | 100% (9/9) | 0 | 0 |
| duration | 100% (9/9) | 100% (7/7) | 0 | 0 |

### handwritten (4 images, 9 medicines; found 7)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 67% (6/9) | 67% (6/9) | 0 | 3 |
| strength | 22% (2/9) | 22% (2/9) | 0 | 7 |
| dosage | 67% (6/9) | 63% (5/8) | 0 | 3 |
| route | 78% (7/9) | 50% (1/2) | 1 | 1 |
| frequency | 44% (4/9) | 44% (4/9) | 0 | 5 |
| duration | 56% (5/9) | 43% (3/7) | 0 | 4 |

### blurry (4 images, 9 medicines; found 9)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 67% (6/9) | 67% (6/9) | 0 | 3 |
| strength | 44% (4/9) | 44% (4/9) | 0 | 5 |
| dosage | 67% (6/9) | 63% (5/8) | 0 | 3 |
| route | 100% (9/9) | 100% (2/2) | 0 | 0 |
| frequency | 100% (9/9) | 100% (9/9) | 0 | 0 |
| duration | 100% (9/9) | 100% (7/7) | 0 | 0 |

### rotated (4 images, 9 medicines; found 9)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 89% (8/9) | 89% (8/9) | 0 | 1 |
| strength | 56% (5/9) | 56% (5/9) | 0 | 4 |
| dosage | 100% (9/9) | 100% (8/8) | 0 | 0 |
| route | 100% (9/9) | 100% (2/2) | 0 | 0 |
| frequency | 100% (9/9) | 100% (9/9) | 0 | 0 |
| duration | 89% (8/9) | 86% (6/7) | 0 | 1 |

### overwritten (4 images, 8 medicines; found 8)

| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |
|---|---|---|---|---|
| name | 88% (7/8) | 86% (6/7) | 0 | 1 |
| strength | 75% (6/8) | 71% (5/7) | 0 | 2 |
| dosage | 88% (7/8) | 83% (5/6) | 0 | 1 |
| route | 100% (8/8) | 100% (1/1) | 0 | 0 |
| frequency | 100% (8/8) | 100% (7/7) | 0 | 0 |
| duration | 88% (7/8) | 80% (4/5) | 1 | 0 |

</details>
