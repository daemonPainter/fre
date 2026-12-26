# Frè

An obsidian plugin to draw key profiles into your notes and store them as blank profile + numerical representation of indents.

*Frè* comes from the Lombard dialect. It means the smith, the hardware shop guy: the one you go to when you need a key made. With this plugin you can keep a "soft" copy of your house keys in your notes.

It is made for fun.

> Most measurements are made up for now. Don't expect a key cut from these drawings to open anything.
>
> A real key code is enough to make a copy of a key. Think twice about where your vault is synced or shared.

## Install

Search for *Fre* in *Settings → Community plugins → Browse*, install and enable it. Until it is listed there, install it by hand.

Download `main.js`, `manifest.json` and `styles.css` from the latest release and copy them into `<your vault>/.obsidian/plugins/fre/`. The blanks are inside `main.js`.

Installing from the source code instead? Copy `assets/` too.

Then enable Frè in *Settings → Community plugins*.

## Usage

Write the blank next to `key`, and the code inside the block:

````
```key ABC1T
12345
```
````

One digit per pin, from head to tip. On the included blanks `1` is the shallowest cut and `5` the deepest.

No blank means generic key:

````
```key
53533
```
````

Two optional lines:

````
```key ABC1T
12345
name: front door
view: primary, front
```
````

- `name` is a caption above the drawing.
- `view` picks what to draw: `primary`, `secondary`, `front`. Default is all three, always in this order.

Drawings are 1:1.

## Blanks

| Type | Key |
|---|---|
| *(none)* | Generic key |
| `ABC1T` | Example blank |

The blanks are made up: they are not the profile of any manufacturer.

Only toothed (pin tumbler) keys.

## Contributing a blank

Your key is missing, or the measurements are wrong? Send a pull request.

A blank is two files with the same name in `assets/`:

- `<id>.json`: blade size and where to cut
- `<id>.svg`: the drawing

`<id>` is lowercase letters and digits only. It is also what you write next to `key`.

### 1. Copy the templates

```bash
cp blueprint/template.json assets/<id>.json
cp blueprint/template.svg assets/<id>.svg
```

### 2. Fill in the JSON

All lengths are in mm.

| Field | Meaning |
|---|---|
| `id` | same as the file name |
| `name` | name of the blank |
| `blade.length` | from shoulder to tip |
| `blade.height` | uncut blade |
| `blade.thickness` | blade thickness |
| `pins.count` | number of pins in the cylinder |
| `pins.positions` | distance of each pin from the shoulder, one per pin, increasing |
| `pins.heights` | for each code digit (`0`-`9`), how much blade is left at the bottom of the cut |
| `pins.angle` | opening of the V cut, degrees |
| `pins.flat` | flat at the bottom of the cut |

Nothing else goes in the JSON. The full schema is in `blueprint/blank.schema.json`.

Heights must be between half and full blade height, and even the deepest cut must stay inside the `cut` line.

### 3. Draw the SVG

One unit is one millimetre. `X = 0` is the left edge of the head, `Y = 0` is the axis, the teeth are on the negative `Y` side.

Required:

- `<path id="outline">`: the key **without cuts**, closed with `Z`
- `<line id="cut">`: the side of the outline where the teeth go, from the shoulder to the start of the tip. It must be horizontal and match a straight segment of the outline
- `<path id="section">`: the blade seen from the tip, closed. `x < 0` is the primary face

Optional:

- `<circle>`: the ring hole
- `<path class="detail">`: grooves, knurling and so on. Add `primary` or `secondary` to draw it on one face only

Rules:

- only `M L H V C S Q T Z` in paths, no arcs
- one stroke per `<path>`
- no `transform`, no `<g>`, no other elements
- outline and section must match `length`, `height` and `thickness` in the JSON

Draw your own shapes. Don't trace manufacturer drawings.

### 4. Check it

You need [Node.js](https://nodejs.org).

```bash
node blueprint/validate.js <id>
```

`OK` means the plugin will load it. Then reload the plugin in Obsidian, draw a key and look at it next to the real one.

### 5. Send it

Open a pull request to the `prod` branch with the two files. Say in the description how you got the measurements.

## Releasing

Work happens on `prod`. To release, bump `version` in `manifest.json` and merge `prod` into `main`: a GitHub action builds the plugin and publishes the release.

## License

[GPL-3.0](LICENSE). Contributions are accepted under the same license.
