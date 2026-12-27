import globals from "globals";

const isFunction = (node) =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression";

const unwrapExport = (statement) =>
  statement.type === "ExportNamedDeclaration" ||
  statement.type === "ExportDefaultDeclaration"
    ? statement.declaration
    : statement;

const isFunctionDeclaration = (statement) => {
  const declaration = unwrapExport(statement);
  return (
    declaration?.type === "FunctionDeclaration" ||
    (declaration?.type === "VariableDeclaration" &&
      declaration.declarations.some(({ init }) => isFunction(init)))
  );
};

const hasBlankLineBetween = (source, previous, next) =>
  /\r?\n[ \t]*\r?\n/.test(
    source.text.slice(previous.range[1], next.range[0]),
  );

const blankLineAfterFunctions = {
  meta: {
    type: "layout",
    docs: {
      description: "Require a blank line after function declarations and properties",
    },
    fixable: "whitespace",
    schema: [],
    messages: {
      expected: "Expected a blank line after a function.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const lineEnding = source.text.includes("\r\n") ? "\r\n" : "\n";

    const checkSequence = (nodes, isFunctionNode) => {
      for (let index = 1; index < nodes.length; index += 1) {
        const previous = nodes[index - 1];
        const next = nodes[index];
        if (!isFunctionNode(previous) || hasBlankLineBetween(source, previous, next))
          continue;

        context.report({
          node: next,
          messageId: "expected",
          fix:
            previous.loc.end.line < next.loc.start.line
              ? (fixer) => {
                  const lineStart =
                    source.text.lastIndexOf("\n", next.range[0] - 1) + 1;
                  return fixer.insertTextBeforeRange(
                    [lineStart, lineStart],
                    lineEnding,
                  );
                }
              : undefined,
        });
      }
    };

    const isFunctionValuedProperty = (property) =>
      property.type === "Property" && isFunction(property.value);

    return {
      Program(node) {
        checkSequence(node.body, isFunctionDeclaration);
      },

      BlockStatement(node) {
        checkSequence(node.body, isFunctionDeclaration);
      },

      StaticBlock(node) {
        checkSequence(node.body, isFunctionDeclaration);
      },

      SwitchCase(node) {
        checkSequence(node.consequent, isFunctionDeclaration);
      },

      ObjectExpression(node) {
        checkSequence(node.properties, isFunctionValuedProperty);
      },
    };
  },
};

export default [
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/build/**", "scripts/", "test/"],
  },
  {
    files: ["**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: globals.node },
    plugins: {
      local: {
        rules: {
          "blank-line-after-functions": blankLineAfterFunctions,
        },
      },
    },
    rules: {
      "local/blank-line-after-functions": "error",
      "no-undef": "error",
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-redeclare": "error",
      "no-constant-condition": "error",
      "no-invalid-regexp": "error",
      "no-func-assign": "error",
      "no-unsafe-finally": "error",
    },
  },
];
