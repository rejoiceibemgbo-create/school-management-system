
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const ALLOWED_ACCESS_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
  'class_teacher',
];

function mapStudent(student: any) {
  return {
    id: student.id,
    schoolId: student.school_id,
    admissionNumber: student.admission_number,
    firstName: student.first_name,
    lastName: student.last_name,
    middleName: student.middle_name || '',
    gender: student.gender,
    dateOfBirth: student.date_of_birth || '',
    classId: student.class_id,
    parentName: student.parent_name || '',
    parentPhone: student.parent_phone || '',
    parentEmail: student.parent_email || '',
    homeAddress: student.home_address || '',
    admissionDate: student.admission_date || '',
    status: student.status,
    createdAt: student.created_at,
    updatedAt: student.updated_at,
  };
}

async function getRequester(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = verifySessionToken(token);

  if (!session || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, school_id, status, role, assigned_class_id')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .maybeSingle();

  if (error || !user || user.status !== 'active') {
    return null;
  }

  if (!ALLOWED_ACCESS_ROLES.includes(user.role)) {
    return null;
  }

  let assignedClassIds: string[] = [];

  if (user.role === 'class_teacher') {
    const { data: assignments, error: assignmentError } = await supabase
      .from('teacher_class_assignments')
      .select('class_id')
      .eq('school_id', SCHOOL_ID)
      .eq('teacher_id', user.id);

    if (assignmentError) {
      console.error('Teacher assignments error:', assignmentError.message);
      return null;
    }

    assignedClassIds = [
      ...new Set(
        (assignments || [])
          .map((assignment) => assignment.class_id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      ),
    ];

    // Support teachers who still have the old single-class assignment.
    if (assignedClassIds.length === 0 && user.assigned_class_id) {
      const { error: migrationError } = await supabase
        .from('teacher_class_assignments')
        .upsert(
          {
            school_id: SCHOOL_ID,
            teacher_id: user.id,
            class_id: user.assigned_class_id,
          },
          {
            onConflict: 'school_id,teacher_id,class_id',
            ignoreDuplicates: true,
          }
        );

      if (migrationError) {
        console.error('Legacy assignment migration error:', migrationError.message);
        return null;
      }

      assignedClassIds = [user.assigned_class_id];
    }

    if (assignedClassIds.length === 0) {
      return null;
    }
  }

  return { user, assignedClassIds };
}

function canAccessAllClasses(role: string) {
  return [
    'super_admin',
    'school_admin',
    'head_teacher',
  ].includes(role);
}

function canAccessClass(requester: any, classId: string) {
  if (canAccessAllClasses(requester.user.role)) {
    return true;
  }

  return (
    requester.user.role === 'class_teacher' &&
    requester.assignedClassIds.includes(classId)
  );
}

// POST: Import multiple students into authorized classes.
export async function POST(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester) {
      return NextResponse.json(
        { error: 'Unauthorized or access not permitted.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { students: incomingStudents } = body;

    if (!Array.isArray(incomingStudents) || incomingStudents.length === 0) {
      return NextResponse.json(
        { error: 'No student data provided for import.' },
        { status: 400 }
      );
    }

    const [{ data: existingStudents, error: studentsError }, { data: classes, error: classesError }] =
      await Promise.all([
        supabase
          .from('students')
          .select('admission_number')
          .eq('school_id', SCHOOL_ID),
        supabase
          .from('classes')
          .select('id, name')
          .eq('school_id', SCHOOL_ID)
          .order('class_order'),
      ]);

    if (studentsError) throw studentsError;
    if (classesError) throw classesError;

    const availableClasses = classes || [];

    if (availableClasses.length === 0) {
      return NextResponse.json(
        { error: 'No classes have been created yet.' },
        { status: 400 }
      );
    }

    const existingAdmissionNumbers = new Set(
      (existingStudents || []).map((student) =>
        String(student.admission_number || '').toLowerCase()
      )
    );

    const currentYear = new Date().getFullYear();
    let nextNum = (existingStudents?.length || 0) + 1;

    const imported: any[] = [];

    for (const item of incomingStudents) {
      if (
        typeof item.firstName !== 'string' ||
        typeof item.lastName !== 'string' ||
        !item.firstName.trim() ||
        !item.lastName.trim()
      ) {
        continue;
      }

      let classId = String(item.classId || '').trim();

      if (!classId && item.className) {
        const matchedClass = availableClasses.find(
          (schoolClass) =>
            schoolClass.name.toLowerCase() ===
            String(item.className).trim().toLowerCase()
        );

        if (matchedClass) {
          classId = matchedClass.id;
        }
      }

      // Do not assign a class teacher's imported students to another class.
      if (!classId && requester.user.role === 'class_teacher') {
        classId = requester.assignedClassIds[0];
      }

      // Preserve the previous default-class behavior for administrators.
      if (!classId && canAccessAllClasses(requester.user.role)) {
        classId = availableClasses[0].id;
      }

      if (!classId || !canAccessClass(requester, classId)) {
        return NextResponse.json(
          {
            error: `You do not have permission to import students into the selected class. Check the class assigned to ${item.firstName} ${item.lastName}.`,
          },
          { status: 403 }
        );
      }

      const schoolClass = availableClasses.find(
        (schoolClass) => schoolClass.id === classId
      );

      if (!schoolClass) {
        return NextResponse.json(
          { error: `The selected class for ${item.firstName} ${item.lastName} does not exist.` },
          { status: 400 }
        );
      }

      let admissionNumber =
        typeof item.admissionNumber === 'string'
          ? item.admissionNumber.trim()
          : '';

      if (admissionNumber) {
        if (existingAdmissionNumbers.has(admissionNumber.toLowerCase())) {
          return NextResponse.json(
            {
              error: `Admission number ${admissionNumber} already exists. Please correct the import file.`,
            },
            { status: 409 }
          );
        }
      } else {
        admissionNumber = `HHEC/${currentYear}/${String(nextNum).padStart(3, '0')}`;

        while (existingAdmissionNumbers.has(admissionNumber.toLowerCase())) {
          nextNum++;
          admissionNumber = `HHEC/${currentYear}/${String(nextNum).padStart(3, '0')}`;
        }

        nextNum++;
      }

      existingAdmissionNumbers.add(admissionNumber.toLowerCase());

      const now = new Date().toISOString();

      const newStudent = {
        id: `std_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        school_id: SCHOOL_ID,
        admission_number: admissionNumber,
        first_name: item.firstName.trim(),
        last_name: item.lastName.trim(),
        middle_name: item.middleName?.trim() || '',
        gender: item.gender?.toLowerCase().startsWith('f') ? 'Female' : 'Male',
        date_of_birth: item.dateOfBirth || '2018-01-01',
        class_id: classId,
        parent_name: item.parentName?.trim() || '',
        parent_phone: item.parentPhone?.trim() || '',
        parent_email: item.parentEmail?.trim() || '',
        home_address: item.homeAddress?.trim() || '',
        admission_date: item.admissionDate || now.split('T')[0],
        status: 'active',
        created_at: now,
        updated_at: now,
      };

      const { data, error } = await supabase
        .from('students')
        .insert(newStudent)
        .select()
        .single();

      if (error) {
        console.error('Student import error:', error.message);

        return NextResponse.json(
          {
            error: `Import stopped while saving ${item.firstName} ${item.lastName}. ${imported.length} students were imported successfully before this error.`,
            importedCount: imported.length,
          },
          { status: 500 }
        );
      }

      imported.push(mapStudent(data));
    }

    return NextResponse.json({
      success: true,
      count: imported.length,
      students: imported,
    });
  } catch (error) {
    console.error('Batch import error:', error);

    return NextResponse.json(
      { error: 'Failed to import students.' },
      { status: 500 }
    );
  }
}

// PUT: Promote students only within classes the requester can access.
export async function PUT(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester) {
      return NextResponse.json(
        { error: 'Unauthorized or access not permitted.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { studentIds, targetClassId, action } = body;

    if (action !== 'promote') {
      return NextResponse.json(
        { error: 'Invalid batch action.' },
        { status: 400 }
      );
    }

    if (
      !Array.isArray(studentIds) ||
      studentIds.length === 0 ||
      !targetClassId
    ) {
      return NextResponse.json(
        { error: 'Student IDs and target class are required.' },
        { status: 400 }
      );
    }

    const uniqueStudentIds = [
      ...new Set(
        studentIds.filter(
          (id: unknown): id is string =>
            typeof id === 'string' && id.trim().length > 0
        ).map((id: string) => id.trim())
      ),
    ];

    if (uniqueStudentIds.length === 0) {
      return NextResponse.json(
        { error: 'No valid student IDs were provided.' },
        { status: 400 }
      );
    }

    const finalTargetClassId = String(targetClassId).trim();

    if (!canAccessClass(requester, finalTargetClassId)) {
      return NextResponse.json(
        { error: 'You cannot promote students into a class outside your assigned classes.' },
        { status: 403 }
      );
    }

    const { data: targetClass, error: classError } = await supabase
      .from('classes')
      .select('id, name')
      .eq('id', finalTargetClassId)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (classError) throw classError;

    if (!targetClass) {
      return NextResponse.json(
        { error: 'Target class does not exist.' },
        { status: 400 }
      );
    }

    const { data: selectedStudents, error: studentError } = await supabase
      .from('students')
      .select('id, class_id')
      .eq('school_id', SCHOOL_ID)
      .in('id', uniqueStudentIds);

    if (studentError) throw studentError;

    if (!selectedStudents || selectedStudents.length !== uniqueStudentIds.length) {
      return NextResponse.json(
        { error: 'Some selected students could not be found. No students were promoted.' },
        { status: 404 }
      );
    }

    const unauthorizedStudent = selectedStudents.find(
      (student) => !canAccessClass(requester, student.class_id)
    );

    if (unauthorizedStudent) {
      return NextResponse.json(
        { error: 'You cannot promote students from classes outside your assignments.' },
        { status: 403 }
      );
    }

    const { data: promotedStudents, error: updateError } = await supabase
      .from('students')
      .update({
        class_id: finalTargetClassId,
        updated_at: new Date().toISOString(),
      })
      .eq('school_id', SCHOOL_ID)
      .in('id', uniqueStudentIds)
      .select('id');

    if (updateError) throw updateError;

    const promotedCount = promotedStudents?.length || 0;

    return NextResponse.json({
      success: true,
      count: promotedCount,
      message: `Successfully promoted ${promotedCount} students to ${targetClass.name}.`,
    });
  } catch (error) {
    console.error('Batch promotion error:', error);

    return NextResponse.json(
      { error: 'Failed to perform batch operation.' },
      { status: 500 }
    );
  }
}
