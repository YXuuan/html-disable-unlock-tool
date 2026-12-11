"""
生成扩展工具栏图标（开启/关闭两套，16/32/48/128）。
设计：圆角方底 + 锁形。
  - ON  ：蓝色底、白色"开锁"（锁梁向右上抬开），表示限制已解除
  - OFF ：灰色底、白色"闭锁"，表示未启用
在 4 倍尺寸绘制后 LANCZOS 降采样，避免小尺寸边缘锯齿。
"""
from PIL import Image, ImageDraw

SS = 4  # 超采样倍数
SIZES = (16, 32, 48, 128)

COLORS = {
    "on": (47, 111, 235),    # #2f6feb
    "off": (154, 164, 178),  # #9aa4b2
}


def draw_icon(state: str, base: int) -> Image.Image:
    n = base * SS
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    pad = n * 0.045
    radius = n * 0.235
    d.rounded_rectangle([pad, pad, n - pad, n - pad], radius=radius, fill=COLORS[state])

    white = (255, 255, 255, 255)
    cx = n / 2

    # 锁体
    body_w = n * 0.44
    body_h = n * 0.30
    body_top = n * 0.545
    d.rounded_rectangle(
        [cx - body_w / 2, body_top, cx + body_w / 2, body_top + body_h],
        radius=n * 0.06,
        fill=white,
    )

    # 锁梁：线宽
    lw = max(2, int(n * 0.085))
    sh_w = n * 0.25      # 锁梁横向半宽
    sh_top = n * 0.245
    sh_bottom = body_top + lw * 0.2

    if state == "off":
        # 闭合锁梁（倒 U）
        d.arc(
            [cx - sh_w, sh_top, cx + sh_w, sh_top + sh_w * 2],
            start=180,
            end=360,
            fill=white,
            width=lw,
        )
        d.line([cx - sh_w, sh_top + sh_w, cx - sh_w, sh_bottom], fill=white, width=lw)
        d.line([cx + sh_w, sh_top + sh_w, cx + sh_w, sh_bottom], fill=white, width=lw)
    else:
        # 开锁：左柱保留，右侧断开并整体抬起
        d.arc(
            [cx - sh_w - n * 0.015, sh_top - n * 0.075, cx + sh_w - n * 0.015, sh_top + sh_w * 2 - n * 0.075],
            start=180,
            end=300,
            fill=white,
            width=lw,
        )
        d.line([cx - sh_w - n * 0.015, sh_top + sh_w - n * 0.075, cx - sh_w - n * 0.015, sh_bottom], fill=white, width=lw)

    # 锁孔
    d.ellipse(
        [cx - n * 0.042, body_top + body_h * 0.30, cx + n * 0.042, body_top + body_h * 0.30 + n * 0.084],
        fill=COLORS[state],
    )
    d.rounded_rectangle(
        [cx - n * 0.018, body_top + body_h * 0.50, cx + n * 0.018, body_top + body_h * 0.85],
        radius=n * 0.018,
        fill=COLORS[state],
    )

    return img.resize((base, base), Image.LANCZOS)


if __name__ == "__main__":
    import os

    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
    os.makedirs(out, exist_ok=True)
    for state in ("on", "off"):
        for size in SIZES:
            draw_icon(state, size).save(os.path.join(out, f"icon-{state}-{size}.png"))
    print("icons ->", out)
