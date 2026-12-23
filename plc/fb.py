"""Shared ST and ladder lowering for fixed-signature function blocks."""
import re

PINS = {
    'TON': ('IN', 'PT'), 'TOF': ('IN', 'PT'), 'TP': ('IN', 'PT'),
    'CTU': ('CU', 'R', 'PV'), 'CTD': ('CD', 'LD', 'PV'),
    'R_TRIG': ('CLK',), 'F_TRIG': ('CLK',),
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def preset(key, text):
    if key == 'PT':
        match = re.fullmatch(r'(?:T|TIME)#(\d+)(MS|S|M)', text.upper())
        check(match, 'PT needs a constant T# duration')
        value = int(match[1]) * {'MS': 1, 'S': 1000, 'M': 60000}[match[2]]
    else:
        check(text.isdecimal(), 'PV needs an unsigned integer')
        value = int(text)
    check(value <= 4294967295, 'preset exceeds u32')
    return value


class Blocks:
    def __init__(self):
        self.slots = 0
        self.blocks = 0
        self.templates = {}

    def extract(self, text):
        def register(m):
            name = m[1].upper()
            check(name not in PINS and name not in self.templates, 'duplicate FB '+name)
            groups = {}
            def collect(group):
                kind = group[1].upper()
                for item in group[2].split(';'):
                    if not item.strip():
                        continue
                    var, typ = [x.strip().upper() for x in item.split(':')]
                    check(var not in groups, 'duplicate local '+var)
                    check(typ=='BOOL' or (kind=='VAR' and typ in PINS), 'unsupported FB member '+item)
                    groups[var] = (kind, typ)
                return ''
            body = re.sub(r'\b(VAR_INPUT|VAR_OUTPUT|VAR)\b(.*?)\bEND_VAR\b', collect, m[2], flags=re.I|re.S)
            self.templates[name] = (groups, body)
            return ''
        return re.sub(r'\bFUNCTION_BLOCK\s+(\w+)\b(.*?)\bEND_FUNCTION_BLOCK\b',
                      register, text, flags=re.I|re.S)

    def call(self, compiler, name, args):
        check(name in compiler.instances, 'unknown FB '+name)
        check(name not in compiler.called, 'only one call per instance: '+name)
        compiler.called.add(name)
        typ = compiler.instances[name]
        if typ in PINS:
            pins = PINS[typ]
            check(set(args)==set(pins), f'{name} requires {pins}')
            check(self.blocks < 64, 'maximum 64 standard instances')
            index = self.blocks
            self.blocks += 1
            code = []
            for pin in pins:
                if pin not in ('PT','PV'):
                    code.extend(args[pin])
            value = args.get('PT',args.get('PV',0))
            compiler.code.append(code+[f'{typ}:{index}:{value}'])
            compiler.tags[name+'.Q'] = 'B'+str(index)
            return
        members, body = self.templates[typ]
        child = type(compiler)(self)
        check(set(args)=={k for k,(role,_) in members.items() if role=='VAR_INPUT'}, 'invalid inputs '+name)
        for key,(role,kind) in members.items():
            if kind!='BOOL':
                child.instance(key,kind)
                continue
            check(self.slots<256,'maximum 256 private BOOLs')
            slot='L'+str(self.slots)
            self.slots+=1
            child.tags[key]=slot
            if role=='VAR_INPUT':
                compiler.code.append(args[key]+['='+slot])
                child.readonly.add(key)
            if role=='VAR_OUTPUT':
                compiler.tags[name+'.'+key]=slot
        child.st(body, nested=True)
        for key,slot in {**child.tags,**child.debug_tags}.items():
            compiler.debug_tags[name+'.'+key]=slot
        compiler.code.extend(child.code)
