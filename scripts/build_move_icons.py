"""Render the simulator's original move pictograms into one browser sprite."""

from math import atan2, cos, sin
from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
UNIT = 8
CELL = 32
ROW = 8
FAMILIES = (
    "ready coin first deal keep mulligan draw shuffle refresh don attach play stage "
    "event attack block counter damage life trigger ko trash rest active power effect "
    "choose reveal search return pass turn forfeit victory rps rock paper scissors"
).split()
GOLD = "#FFD27D"
MINT = "#7DE5C8"
BLUE = "#99CBFF"
CORAL = "#FFA08C"
LILAC = "#CEB3FE"
INK = "#172936"
LIGHT = "#F1F6F3"


def tile(family):
    image = Image.new("RGBA", (CELL * UNIT, CELL * UNIT))
    draw = ImageDraw.Draw(image)

    def points(coords):
        return [(round(x * UNIT), round(y * UNIT)) for x, y in coords]

    def box(coords):
        return tuple(round(p * UNIT) for p in coords)

    def line(coords, fill=LIGHT, width=1.8):
        coords = points(coords)
        w = round(width * UNIT)
        draw.line(coords, fill=fill, width=w, joint="curve")
        r = w / 2
        for x, y in (coords[0], coords[-1]):
            draw.ellipse((x-r, y-r, x+r, y+r), fill=fill)

    def polygon(coords, color, fill=INK, width=1.65):
        draw.polygon(points(coords), fill)
        line([*coords, coords[0]], color, width)

    def dot(x, y, r, color):
        draw.ellipse(box((x-r, y-r, x+r, y+r)), fill=color)

    def ring(x, y, r, color, inside=INK, width=1.75):
        draw.ellipse(box((x-r, y-r, x+r, y+r)), fill=inside, outline=color, width=round(width*UNIT))

    def arc(bounds, start, end, color, width=1.7):
        draw.arc(box(bounds), start, end, fill=color, width=round(width*UNIT))

    def arrow(coords, color, size=3.5, width=1.8):
        line(coords, color, width)
        (x0,y0),(x,y) = coords[-2:]
        angle = atan2(y-y0, x-x0)
        ends = [(x-size*cos(angle+a), y-size*sin(angle+a)) for a in (-.62,.62)]
        line([ends[0], (x,y), ends[1]], color, width)

    def card(x, y, color=LIGHT, w=11, h=16, tilt=0):
        corners = [(x+tilt,y), (x+w+tilt,y), (x+w,y+h), (x,y+h)]
        polygon(corners, color)
        line([(x+2.5+tilt,y+3.0), (x+4.7+tilt,y+3.0)], color, 1)

    def spark(x, y, r, color):
        shape = [(x,y-r),(x+r*.25,y-r*.25),(x+r,y),(x+r*.25,y+r*.25),
                 (x,y+r),(x-r*.25,y+r*.25),(x-r,y),(x-r*.25,y-r*.25)]
        draw.polygon(points(shape), color)

    def shield(color):
        polygon([(16,4),(26,8),(25,16),(22,22),(16,27),(10,22),(7,16),(6,8)],color)

    def bolt(x, y, color, scale=1):
        shape = [(6,0),(0,10),(5,10),(3,18),(12,6),(7,6),(11,0)]
        polygon([(x+u*scale,y+v*scale) for u,v in shape],color,color,.8)

    def flag(color, low=False):
        line([(8,27),(8,5)],LIGHT,1.9)
        y = 14 if low else 6
        polygon([(9,y),(17,y+1),(23,y),(22,y+7),(16,y+8),(9,y+7)],color)

    if family == "ready":
        card(7,5,BLUE,14,21,1)
        line([(12,17),(16,21),(25,11)],MINT,2.8)
    elif family == "coin":
        ring(16,16,10,GOLD)
        ring(16,16,7.1,GOLD,width=1)
        spark(16,16,5.3,LIGHT)
        spark(26,6,2.6,GOLD)
    elif family == "first":
        flag(MINT)
        arrow([(13,24),(24,24)],MINT,3)
    elif family == "deal":
        card(5,9,LILAC,10,15,-2)
        card(11,7,BLUE,10,15)
        card(17,8,MINT,10,15,2)
    elif family == "keep":
        card(7,5,BLUE,12,18)
        card(13,7,MINT,12,18)
        line([(17,16),(19,18),(23,13)],MINT,1.8)
    elif family == "mulligan":
        card(12,8,GOLD,9,14)
        arc((4,4,28,28),212,349,BLUE)
        line([(25,9),(27,14),(29,9)],BLUE)
        arc((4,4,28,28),32,169,BLUE)
        line([(3,22),(5,18),(8,22)],BLUE)
    elif family == "draw":
        card(5,12,BLUE,11,15,-1)
        card(12,7,MINT,11,15,1)
        arrow([(22,11),(27,6)],GOLD,3)
    elif family == "shuffle":
        arrow([(5,9),(10,9),(21,23),(27,23)],LILAC)
        arrow([(5,23),(10,23),(21,9),(27,9)],MINT)
    elif family == "refresh":
        arc((5,5,27,27),27,298,MINT,2.4)
        line([(19,4),(24,6),(20,10)],MINT,2)
        line([(11,16),(15,20),(21,12)],LIGHT,2)
    elif family == "don":
        ring(16,16,11,GOLD)
        ring(16,16,8.4,GOLD,width=1)
        bolt(12,10,GOLD,.67)
    elif family == "attach":
        card(14,4,BLUE,11,16)
        ring(11,21,6.5,GOLD)
        line([(8,21),(14,21)],GOLD,1.5)
        line([(11,18),(11,24)],GOLD,1.5)
        arrow([(18,23),(20,21),(21,18)],MINT,2.2,1.4)
    elif family == "play":
        polygon([(4,22),(15,18),(28,21),(17,26)],BLUE)
        card(11,5,MINT,12,16,1)
        spark(24,9,2.6,GOLD)
    elif family == "stage":
        polygon([(5,22),(9,17),(22,17),(27,22),(25,25),(7,25)],MINT)
        line([(16,18),(16,5)],LIGHT,1.8)
        polygon([(17,6),(24,14),(17,14)],GOLD,GOLD,1)
        polygon([(13,9),(9,14),(13,14)],BLUE,BLUE,1)
    elif family == "event":
        card(8,5,LILAC,15,21,1)
        bolt(12,8,GOLD,.87)
        spark(26,7,2.5,LILAC)
    elif family == "attack":
        polygon([(9,20),(22,7),(27,5),(25,10),(13,23)],CORAL)
        line([(8,17),(16,25)],GOLD,2)
        line([(11,21),(6,26)],LIGHT,2.6)
        line([(6,11),(11,7)],CORAL,1.25)
        line([(18,26),(23,21)],CORAL,1.25)
    elif family == "block":
        shield(BLUE)
        line([(16,9),(16,21)],BLUE,2)
        line([(11,15),(21,15)],LIGHT,1.6)
    elif family == "counter":
        shield(LILAC)
        arrow([(20,19),(20,16),(17,13),(11,13)],GOLD,3.6)
    elif family == "damage":
        polygon([(17,4),(19,12),(26,9),(23,16),(28,20),(20,21),
                 (17,28),(12,22),(5,24),(8,17),(4,13),(12,12)],CORAL)
        bolt(13,11,GOLD,.65)
    elif family == "life":
        polygon([(16,26),(6,16),(5,11),(8,7),(12,7),(16,11),(20,7),
                 (24,7),(27,11),(26,16)],CORAL)
        line([(9,16),(13,16),(15,13),(17,19),(19,16),(23,16)],LIGHT,1.5)
    elif family == "trigger":
        card(7,8,CORAL,13,19)
        bolt(14,5,GOLD)
        line([(5,8),(3,6)],GOLD,1.3)
        line([(11,5),(10,3)],GOLD,1.3)
    elif family == "ko":
        polygon([(6,7),(16,7),(13,15),(17,15),(11,25),(6,25)],CORAL)
        polygon([(20,5),(26,5),(26,23),(16,23),(21,13),(17,13)],LILAC)
    elif family == "trash":
        polygon([(9,11),(24,11),(22,26),(11,26)],BLUE)
        line([(7,9),(25,9)],LIGHT,2.2)
        line([(12,6),(19,6)],BLUE,2)
        line([(14,14),(15,22)],BLUE,1.3)
        line([(19,14),(18,22)],BLUE,1.3)
    elif family == "rest":
        card(5,15,GOLD,22,12)
        arrow([(12,5),(16,5),(20,8),(21,12)],LILAC,3)
    elif family == "active":
        card(11,6,MINT,14,20)
        arrow([(5,22),(5,14),(7,10)],MINT,3)
        spark(24,6,3.3,LIGHT)
    elif family == "power":
        polygon([(16,5),(25,15),(20,15),(20,21),(12,21),(12,15),(7,15)],GOLD)
        line([(12,25),(20,25)],GOLD,2)
        spark(25,8,2.4,LIGHT)
    elif family == "effect":
        ring(15,17,8,LILAC,width=1.6)
        spark(15,17,6.0,LIGHT)
        spark(24,7,4.0,GOLD)
        dot(6,9,1.4,LILAC)
        dot(23,24,1.5,LILAC)
    elif family == "choose":
        for x,y,dx,dy in [(5,5,1,1),(27,5,-1,1),(5,27,1,-1),(27,27,-1,-1)]:
            line([(x+dx*5,y),(x,y),(x,y+dy*5)],MINT,1.7)
        polygon([(12,11),(22,16),(17,18),(15,23)],LIGHT,INK,1.8)
    elif family == "reveal":
        polygon([(3,16),(9,10),(15,8),(21,9),(29,16),(23,22),(17,24),(10,22)],BLUE)
        ring(16,16,4.5,MINT)
        dot(16,16,1.5,LIGHT)
    elif family == "search":
        card(5,8,BLUE,13,19)
        ring(18,13,6.5,MINT)
        line([(23,18),(28,24)],GOLD,2.5)
    elif family == "return":
        card(15,9,BLUE,11,17)
        arrow([(17,19),(14,14),(10,12),(5,12)],MINT,4.5,2)
    elif family == "pass":
        line([(5,11),(11,16),(5,21)],BLUE,2)
        line([(14,11),(20,16),(14,21)],BLUE,2)
        line([(26,10),(26,22)],LIGHT,1.8)
    elif family == "turn":
        arc((5,6,27,27),40,307,LILAC,2)
        line([(21,5),(25,8),(20,10)],LILAC,1.7)
        line([(16,10),(16,17),(21,19)],LIGHT,1.7)
    elif family == "forfeit":
        flag(CORAL,True)
        line([(18,4),(18,10)],GOLD,1.7)
        line([(15,8),(18,11),(21,8)],GOLD,1.6)
    elif family == "victory":
        polygon([(10,7),(22,7),(21,15),(18,19),(14,19),(11,15)],GOLD)
        line([(9,9),(5,9),(6,13),(10,15)],GOLD,1.7)
        line([(23,9),(27,9),(26,13),(22,15)],GOLD,1.7)
        line([(16,19),(16,24)],LIGHT,2)
        line([(11,25),(21,25)],GOLD,2)
    elif family == "rps":
        arrow([(10,9),(14,6),(20,7)],LILAC,2.8)
        arrow([(24,13),(25,18),(22,22)],BLUE,2.8)
        arrow([(16,25),(10,24),(7,20)],MINT,2.8)
        ring(7,14,3,LIGHT)
        ring(24,9,3,LIGHT)
        ring(20,25,3,LIGHT)
    elif family == "rock":
        polygon([(5,20),(8,12),(16,7),(22,8),(27,18),(24,24),(10,25)],GOLD)
        line([(8,12),(15,14),(20,9)],GOLD,1.3)
        line([(15,14),(17,20),(25,19)],LIGHT,1.3)
    elif family == "paper":
        polygon([(7,5),(19,5),(25,11),(25,27),(7,26)],BLUE)
        line([(19,6),(19,12),(24,12)],LIGHT,1.4)
        line([(11,16),(21,16)],BLUE,1.2)
        line([(11,20),(18,20)],BLUE,1.2)
    elif family == "scissors":
        ring(9,22,4.1,CORAL)
        ring(21,24,4.1,CORAL)
        line([(12,19),(23,5)],LIGHT,2.2)
        line([(18,21),(9,5)],BLUE,2.2)
        dot(15.5,15.5,1.8,GOLD)
    else:
        raise ValueError(f"No illustration for {family}")
    return image.resize((CELL*3,CELL*3), Image.Resampling.LANCZOS)


def main():
    size = CELL * 3
    sheet = Image.new("RGBA", (size * ROW, size * ((len(FAMILIES) + ROW - 1) // ROW)))
    for index, family in enumerate(FAMILIES):
        sheet.paste(tile(family), ((index % ROW) * size, (index // ROW) * size))
    destination = ROOT / "public/benchmark-tables/move-assets/move-icons.webp"
    destination.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(destination, "WEBP", lossless=True, method=6)


if __name__ == "__main__":
    main()
