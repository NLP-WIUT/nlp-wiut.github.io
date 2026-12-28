# NLP Judge: website

Static site for the automatic judge of 6COSC032C Natural Language Processing, served by GitHub Pages at
https://nlp-wiut.github.io. There is no build step: a push to `main` publishes it.

- `config.js`: address of the judge server
- `app.js`, `style.css`, `index.html`: the site
- `runner.js`: runs Python inside the browser (Pyodide in a web worker), for the Run buttons and the code editor
- `vendor/`: marked 18.4.4 (MIT), DOMPurify 3.5.2 (Apache-2.0 / MPL-2.0), CodeMirror 5.65.21 (MIT), Pyodide 314.0.8 (MPL-2.0)

Problems, tests and accounts live on the server, not here. This repository is public, so never add
reference solutions, hidden tests or passwords to it.
