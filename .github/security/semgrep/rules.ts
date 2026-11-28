function display(element: HTMLElement, value: string) {
  // ruleid: javascript-code-execution
  eval(value);
  // ruleid: javascript-code-execution
  new Function(value);
  // ruleid: html-injection
  element.innerHTML = value;
  // ruleid: html-injection
  document.write(value);
  // ok: html-injection
  element.textContent = value;
}
