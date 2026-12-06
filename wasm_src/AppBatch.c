#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <zlib.h>

typedef struct {
    double x, y;
} Point;

typedef struct {
    char *data;
    size_t length, capacity;
} Buffer;

static int digit(char c) {
    return c >= '0' && c <= '9';
}

static const char *spaces(const char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r' || *p == '\f') ++p;
    return p;
}

static const char *separator(const char *p) {
    p = spaces(p);
    return *p == ',' ? spaces(p + 1) : p;
}

static const char *read_number(const char *p, double *value) {
    const char *start = p;
    int negative = *p == '-';
    if (*p == '+' || negative) ++p;
    if (!digit(*p) && !(*p == '.' && digit(p[1]))) return NULL;

    const char *digits = p;
    double numerator = 0, scale = 1;
    while (digit(*p)) numerator = numerator * 10 + (*p++ - '0');
    if (*p == '.') {
        ++p;
        while (digit(*p)) {
            numerator = numerator * 10 + (*p++ - '0');
            scale *= 10;
        }
    }
    if (p - digits <= 15 && *p != 'e' && *p != 'E') {
        // The numerator and the power of ten are exactly representable here.
        *value = negative ? -numerator / scale : numerator / scale;
        return separator(p);
    }

    if (*p == 'e' || *p == 'E') {
        ++p;
        if (*p == '+' || *p == '-') ++p;
        if (!digit(*p)) return NULL;
        while (digit(*p)) ++p;
    }
    char *end;
    *value = strtod(start, &end);
    return end == p && isfinite(*value) ? separator(p) : NULL;
}

// Match PDFKit's six decimal places, including its rounding of negative ties.
static char *write_number(char *p, double value) {
    if (!(value > -1e8 && value < 1e8)) return NULL;
    double scaled = value * 1e6;
    double lower = floor(scaled);
    int64_t fixed = (int64_t)lower + (scaled - lower >= 0.5);
    if (fixed < 0) {
        *p++ = '-';
        fixed = -fixed;
    }
    uint64_t integer = (uint64_t)fixed / 1000000;
    uint32_t fraction = (uint32_t)(fixed % 1000000);
    char reversed[9];
    unsigned n = 0;
    do {
        reversed[n++] = '0' + integer % 10;
        integer /= 10;
    } while (integer);
    while (n) *p++ = reversed[--n];
    if (fraction) {
        *p++ = '.';
        for (uint32_t divisor = 100000; fraction; divisor /= 10) {
            *p++ = '0' + fraction / divisor;
            fraction %= divisor;
        }
    }
    *p++ = ' ';
    return p;
}

static int write_command(Buffer *out, char op, const Point *points, unsigned count) {
    // At most six signed coordinates, the operator, and a terminator.
    if (out->capacity - out->length < 112) {
        if (out->capacity >= 32 * 1024 * 1024) return 0;
        size_t capacity = out->capacity ? 2 * out->capacity : 256;
        char *data = realloc(out->data, capacity);
        if (!data) return 0;
        out->data = data;
        out->capacity = capacity;
    }
    char *p = out->data + out->length;
    for (unsigned i = 0; i < count; ++i) {
        p = write_number(p, points[i].x);
        if (!p) return 0;
        p = write_number(p, points[i].y);
        if (!p) return 0;
    }
    *p++ = op;
    *p++ = '\n';
    out->length = (size_t)(p - out->data);
    return 1;
}

static int different(Point a, Point b) {
    return a.x != b.x || a.y != b.y;
}

// Return complete PDF path operators, or NULL for the existing SVG renderer.
// The caller owns the returned string. Arcs use the renderer's existing approximation.
char *compilePath(const char *input) {
    Buffer out = {0};
    Point current = {0}, start = {0}, control = {0};
    char command = 0, last = 0;
    size_t subpath = 0;
    int has_segment = 0;
    const char *p = spaces(input);
    while (*p) {
        if ((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z')) {
            command = *p++;
            p = separator(p);
        }
        int relative = command >= 'a' && command <= 'z';
        char op = relative ? command - 'a' + 'A' : command;
        unsigned argc;
        switch (op) {
            case 'Z': argc = 0; break;
            case 'H': case 'V': argc = 1; break;
            case 'M': case 'L': case 'T': argc = 2; break;
            case 'Q': case 'S': argc = 4; break;
            case 'C': argc = 6; break;
            default: goto fallback;
        }
        if (!last && op != 'M') goto fallback;
        double args[6];
        for (unsigned i = 0; i < argc; ++i) {
            p = read_number(p, &args[i]);
            if (!p) goto fallback;
        }
        Point points[3];
        Point offset = relative ? current : (Point){0};
        for (unsigned i = 0; i < argc / 2; ++i) {
            points[i] = (Point){args[2*i] + offset.x, args[2*i+1] + offset.y};
        }
        if (op == 'M') {
            if (!has_segment) out.length = subpath;
            subpath = out.length;
            has_segment = 0;
            start = current = points[0];
            if (!write_command(&out, 'm', points, 1)) goto fallback;
            command = relative ? 'l' : 'L';
        } else if (op == 'Z') {
            has_segment |= different(start, current);
            current = start;
            if (!write_command(&out, 'h', points, 0)) goto fallback;
            command = 0;
        } else if (op == 'L' || op == 'H' || op == 'V') {
            if (op == 'H') points[0] = (Point){args[0] + offset.x, current.y};
            if (op == 'V') points[0] = (Point){current.x, args[0] + offset.y};
            has_segment |= different(points[0], current);
            current = points[0];
            if (!write_command(&out, 'l', points, 1)) goto fallback;
        } else {
            if (op == 'S') {
                points[2] = points[1];
                points[1] = points[0];
                points[0] = last == 'C'
                    ? (Point){current.x + (current.x - control.x), current.y + (current.y - control.y)}
                    : current;
                op = 'C';
            }
            if (op == 'T') {
                points[1] = points[0];
                points[0] = last == 'Q'
                    ? (Point){current.x + (current.x - control.x), current.y + (current.y - control.y)}
                    : current;
                op = 'Q';
            }
            control = op == 'C' ? points[1] : points[0];
            if (op == 'Q') {
                points[2] = points[1];
                points[0] = (Point){current.x + (2.0/3) * (control.x - current.x),
                                    current.y + (2.0/3) * (control.y - current.y)};
                points[1] = (Point){points[2].x + (2.0/3) * (control.x - points[2].x),
                                    points[2].y + (2.0/3) * (control.y - points[2].y)};
            }
            has_segment |= different(points[0], current) || different(points[1], current)
                        || different(points[2], current);
            current = points[2];
            if (!write_command(&out, 'c', points, 3)) goto fallback;
        }
        last = op;
    }
    if (!out.data) return NULL;
    if (!has_segment) out.length = subpath;
    out.data[out.length ? out.length - 1 : 0] = '\0';
    return out.data;

fallback:
    free(out.data);
    return NULL;
}

unsigned pdfDeflateBound(unsigned length) {
    return compressBound(length);
}

unsigned pdfDeflate(const unsigned char *input, unsigned length,
                    unsigned char *output, unsigned capacity) {
    unsigned long written = capacity;
    return compress2(output, &written, input, length, Z_DEFAULT_COMPRESSION) == Z_OK
        ? written : 0;
}

int inflateGzip(const unsigned char *input, unsigned length,
                unsigned char *output, unsigned size) {
    z_stream stream = {
        .next_in = (Bytef *)input,
        .avail_in = length,
        .next_out = output,
        .avail_out = size
    };
    if (inflateInit2(&stream, 15 + 16) != Z_OK) return 0;
    int status = inflate(&stream, Z_FINISH);
    // zlib verifies the gzip checksum. Leave concatenated members to the browser.
    int valid = status == Z_STREAM_END && !stream.avail_in && !stream.avail_out;
    inflateEnd(&stream);
    return valid;
}
