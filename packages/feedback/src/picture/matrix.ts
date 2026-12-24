type Style = CSSStyleDeclaration;
const number = (value: string | undefined) => Number.parseFloat(value ?? "") || 0;

/** `translate`, `rotate`, `scale` and `transform` together, or nothing. */
export function transformOf(
  style: Style,
  element: Element | undefined,
  width = element instanceof HTMLElement ? element.offsetWidth : 0,
  height = element instanceof HTMLElement ? element.offsetHeight : 0,
): DOMMatrix | undefined {
  const { translate, rotate, scale, transform } = style;
  const set = (value: string | undefined) => value && value !== "none";
  if (!set(translate) && !set(rotate) && !set(scale) && !set(transform)) return undefined;
  if (element && style.display === "inline" && !(element instanceof SVGElement)) return undefined;
  const matrix = new DOMMatrix();
  if (set(translate)) {
    const [x = "0", y = "0"] = translate.split(" ");
    const length = (value: string, whole: number) => {
      let sum = 0;
      for (const [, amount, unit] of value.matchAll(/(-?[\d.]+)(px|%)/g))
        sum += unit === "%" ? (Number(amount) / 100) * whole : Number(amount);
      return sum;
    };
    matrix.translateSelf(length(x, width), length(y, height));
  }
  if (set(rotate)) {
    // "45deg", "y 45deg" or "0 1 0 45deg"
    const parts = rotate.split(" ");
    const angle = number(parts.pop());
    const [x, y, z] =
      parts.length === 3 ? parts.map(number) : ["x", "y", "z"].map((axis) => +(parts[0] === axis));
    if (x || y || z) matrix.rotateAxisAngleSelf(x, y, z, angle);
    else matrix.rotateSelf(0, 0, angle);
  }
  if (set(scale)) {
    const [x = 1, y = x] = scale.split(" ").map(number);
    matrix.scaleSelf(x, y);
  }
  if (set(transform)) matrix.multiplySelf(new DOMMatrix(transform));
  return matrix.isIdentity ? undefined : matrix;
}
