#!/usr/bin/env python3
"""The "onboard" wordmark as one connected pen line (hand-drawn, no font): solid strokes over joining strokes that fade as they
pass under the next letter, white running into ice blue. Prints the <svg>: python3 tools/logo.py"""
# each letter: solid strokes S, joining strokes F (fade from their start to their end, drawn underneath). Units: x-height 43..79, ascender 9
def o(x): return [f"M{x+20} 43C{x+9} 43 {x+2} 54 {x+2} 64C{x+2} 73 {x+7} 79 {x+14} 79C{x+24} 79 {x+31} 68 {x+31} 57C{x+31} 48 {x+27} 43 {x+20} 43"],[]
def n(x): return [f"M{x+5} 43C{x+5} 55 {x+3} 68 {x+2} 79",f"M{x+3} 74C{x+7} 57 {x+14} 43 {x+23} 43C{x+31} 43 {x+31} 50 {x+30} 57C{x+29} 64 {x+28} 67 {x+28} 71C{x+28} 76 {x+31} 79 {x+35} 79"],[]
def b(x): return [f"M{x+9} 9C{x+7} 28 {x+3} 50 {x+3} 65C{x+3} 74 {x+8} 79 {x+14} 79C{x+24} 79 {x+31} 68 {x+31} 57C{x+31} 48 {x+27} 43 {x+21} 43"],[(f"M{x+21} 43C{x+14} 43 {x+8} 50 {x+4} 62",(x+21,43),(x+5,60))]
def a(x): return [f"M{x+12} 79C{x+6} 79 {x+2} 74 {x+2} 66C{x+2} 55 {x+10} 43 {x+21} 43C{x+31} 43 {x+31} 50 {x+30} 57C{x+29} 64 {x+28} 67 {x+28} 71C{x+28} 76 {x+31} 79 {x+35} 79"],[(f"M{x+12} 79C{x+20} 79 {x+26} 69 {x+30} 56",(x+12,79),(x+29,59))]
def r(x): return [f"M{x+5} 43C{x+5} 55 {x+3} 68 {x+2} 79",f"M{x+3} 74C{x+7} 57 {x+15} 43 {x+29} 43"],[]
def d(x): return [f"M{x+12} 79C{x+6} 79 {x+2} 74 {x+2} 66C{x+2} 55 {x+10} 43 {x+21} 43C{x+26} 43 {x+29} 45 {x+31} 48",f"M{x+38} 9C{x+36} 26 {x+29} 55 {x+28} 69C{x+28} 76 {x+31} 79 {x+35} 79C{x+39} 79 {x+42} 77 {x+45} 73"],[(f"M{x+12} 79C{x+20} 79 {x+26} 69 {x+31} 54",(x+12,79),(x+30,57))]
def low(x,to): return (f"M{x+35} 79C{x+42} 79 {x+to-5} 66 {x+to} 49",(x+35,79),(x+to-2,55))      # out of the foot, up to the next letter
def high(x,to): return (f"M{x+31} 55C{x+33} 61 {x+39} 60 {x+to} 47",(x+31,55),(x+to-1,49))        # out of the side of o and b
def mix(a,b,t):
    t=max(0,min(1,t)); p=lambda c:[int(c[i:i+2],16) for i in (1,3,5)]; return '#'+''.join(f'{round(u+(v-u)*t):02x}' for u,v in zip(p(a),p(b)))
def build(sk=15,sw=8,top="#ffffff",bot="#8fb8ff",end=.2,uid="lg"):
    L=[(o,42,('h',47)),(n,46,('l',52)),(b,42,('h',45)),(o,42,('h',45)),(a,48,('l',53)),(r,34,None),(d,46,None)]
    x=0; S=[]; F=[]
    for f,adv,j in L:
        s,q=f(x); F+=[(len(S),)+z for z in q]; 
        S+=s
        if j: F.append((len(S)-1,)+(low if j[0]=='l' else high)(x,j[1]))
        x+=adv
    defs=f'<linearGradient id="{uid}" gradientUnits="userSpaceOnUse" x1="0" y1="20" x2="0" y2="82"><stop offset="0" stop-color="{top}"/><stop offset="1" stop-color="{bot}"/></linearGradient>'
    body=''
    for i,(k,p,(ax,ay),(bx,by)) in enumerate(F):
        c0=mix(top,bot,(ay-20)/62)
        defs+=f'<linearGradient id="{uid}{i}" gradientUnits="userSpaceOnUse" x1="{ax}" y1="{ay}" x2="{bx}" y2="{by}"><stop offset=".08" stop-color="{c0}"/><stop offset="1" stop-color="{c0}" stop-opacity="{end}"/></linearGradient>'
        body+=f'<path stroke="url(#{uid}{i})" d="{p}"/>'
    body+=''.join(f'<path stroke="url(#{uid})" d="{p}"/>' for p in S)
    return defs,f'<g transform="skewX(-{sk})" fill="none" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">{body}</g>',x

if __name__ == "__main__":
    de, g, x = build()
    print(f'<svg viewBox="-25 3 {x + 34} 84" aria-hidden="true"><defs>{de}</defs>{g}</svg>')
