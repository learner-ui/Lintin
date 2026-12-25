import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

test("modal owners do not close on an incomplete pointer gesture", () => {
  const offenders = [];
  function visitDirectory(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visitDirectory(file);
      else if (file.endsWith(".tsx")) {
        const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        function visit(node) {
          if (ts.isJsxAttribute(node) && ["onPointerDown", "onMouseDown"].includes(node.name.getText(source)) && /\b(?:onClose|onCancel|dismiss|requestClose|close|closeOverlay|closeHelp)\s*\(/.test(node.initializer?.getText(source) ?? "")) offenders.push(file);
          if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const attributes = node.attributes.properties;
            const backdrop = attributes.some(a => ts.isJsxSpreadAttribute(a) && /backdrop/i.test(a.expression.getText(source)));
            if (backdrop && attributes.some(a => ts.isJsxAttribute(a) && a.name.getText(source) === "inert")) offenders.push(`${file}: inert backdrop`);
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
  }
  visitDirectory("components");
  visitDirectory("app");
  assert.deepEqual(offenders, [], "Use the complete-click backdrop lifecycle; local browser tests verify behavior.");
});
